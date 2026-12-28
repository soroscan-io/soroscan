use std::path::Path;

use zstd::bulk::{Compressor, decompress};

use crate::error::{Error, Result};
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::file::Seal;
use crate::history::model::{Address, LifeEvent, Program, Subject, Transaction};
use crate::history::packed::{Packer, Unpacker};
use crate::history::rows::Position;
use crate::history::stream::Items;

const BLOCK_BYTES: usize = 1 << 16;
const LEVEL: i32 = 9;

// no block is larger than this, because no transaction comes near it
const LARGEST_BLOCK: usize = 1 << 26;

/// The events of a transaction and what else is kept of it. Names stand here in
/// full, because there are few of these transactions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredLives {
  pub position: Position,
  /// Of the transaction, for a fee bump of the outer one.
  pub hash: [u8; 32],
  pub source: Address,
  /// The contract that the transaction called itself, and the function.
  pub called: Option<([u8; 32], Vec<u8>)>,
  pub events: Vec<LifeEvent>,
}

impl StoredLives {
  /// None when the transaction has no event.
  pub fn of(position: Position, transaction: &Transaction) -> Option<Self> {
    let called = transaction.called();
    (!transaction.lives.is_empty()).then(|| Self {
      position,
      hash: transaction.hash,
      source: transaction.row.source,
      called: called.map(|(contract, function)| (contract, function.to_vec())),
      events: transaction.lives.clone(),
    })
  }

  // without its position
  fn pack(&self, out: &mut Packer) {
    out.0.extend(self.hash);
    put_address(out, &self.source);
    out.number(u8::from(self.called.is_some()));
    if let Some((contract, function)) = &self.called {
      out.0.extend(contract);
      out.bytes(function);
    }
    out.number(u64::try_from(self.events.len()).unwrap_or(u64::MAX));
    for event in &self.events {
      put_event(out, event);
    }
  }

  // None unless every event has a later place than the one before
  fn unpack(position: Position, bytes: &mut Unpacker<'_>) -> Option<Self> {
    let hash = take_id(bytes)?;
    let source = take_address(bytes)?;
    let called = match bytes.number::<u8>()? {
      0 => None,
      1 => Some((take_id(bytes)?, bytes.bytes()?.to_vec())),
      _ => return None,
    };
    let count = bytes.number()?;
    let events = (0..count).map(|_: usize| take_event(bytes));
    let events: Vec<LifeEvent> = events.collect::<Option<_>>()?;
    let places = events.iter().map(LifeEvent::place);
    let in_order = places.is_sorted_by(|one, other| one < other);
    (in_order && !events.is_empty()).then_some(Self {
      position,
      hash,
      source,
      called,
      events,
    })
  }
}

fn put_event(out: &mut Packer, event: &LifeEvent) {
  let (number, _) = event.place();
  out.0.push(number);
  match event {
    LifeEvent::Uploaded { code, until } => {
      out.0.extend(code);
      out.number(*until);
    }
    LifeEvent::Created {
      contract,
      program,
      until,
      deployer,
    } => {
      out.0.extend(contract);
      put_program(out, program);
      out.number(*until);
      out.number(u8::from(deployer.is_some()));
      if let Some(deployer) = deployer {
        put_address(out, deployer);
      }
    }
    LifeEvent::Changed {
      contract,
      program,
      before,
    } => {
      out.0.extend(contract);
      put_program(out, program);
      put_program(out, before);
    }
    LifeEvent::Restored { subject, until } | LifeEvent::Extended { subject, until } => {
      let (kind, id) = match subject {
        Subject::Contract(id) => (0, id),
        Subject::Code(id) => (1, id),
      };
      out.0.push(kind);
      out.0.extend(id);
      out.number(*until);
    }
  }
}

fn take_event(bytes: &mut Unpacker<'_>) -> Option<LifeEvent> {
  Some(match bytes.number::<u8>()? {
    0 => LifeEvent::Uploaded {
      code: take_id(bytes)?,
      until: bytes.number()?,
    },
    1 => LifeEvent::Created {
      contract: take_id(bytes)?,
      program: take_program(bytes)?,
      until: bytes.number()?,
      deployer: match bytes.number::<u8>()? {
        0 => None,
        1 => Some(take_address(bytes)?),
        _ => return None,
      },
    },
    2 => LifeEvent::Changed {
      contract: take_id(bytes)?,
      program: take_program(bytes)?,
      before: take_program(bytes)?,
    },
    3 => LifeEvent::Restored {
      subject: take_subject(bytes)?,
      until: bytes.number()?,
    },
    4 => LifeEvent::Extended {
      subject: take_subject(bytes)?,
      until: bytes.number()?,
    },
    _ => return None,
  })
}

fn take_subject(bytes: &mut Unpacker<'_>) -> Option<Subject> {
  match bytes.number::<u8>()? {
    0 => Some(Subject::Contract(take_id(bytes)?)),
    1 => Some(Subject::Code(take_id(bytes)?)),
    _ => None,
  }
}

fn put_program(out: &mut Packer, program: &Program) {
  match program {
    Program::Wasm(code) => {
      out.0.push(0);
      out.0.extend(code);
    }
    Program::Token => out.0.push(1),
    Program::Reference { owner, tag } => {
      out.0.push(2);
      put_address(out, owner);
      out.bytes(tag);
    }
  }
}

fn take_program(bytes: &mut Unpacker<'_>) -> Option<Program> {
  Some(match bytes.number::<u8>()? {
    0 => Program::Wasm(take_id(bytes)?),
    1 => Program::Token,
    2 => Program::Reference {
      owner: take_address(bytes)?,
      tag: bytes.bytes()?.to_vec(),
    },
    _ => return None,
  })
}

fn put_address(out: &mut Packer, address: &Address) {
  let (kind, id) = match address {
    Address::Account(id) => (0, id),
    Address::Contract(id) => (1, id),
    Address::Pool(id) => (2, id),
  };
  out.0.push(kind);
  out.0.extend(id);
}

fn take_address(bytes: &mut Unpacker<'_>) -> Option<Address> {
  let kind = match bytes.number::<u8>()? {
    0 => Address::Account,
    1 => Address::Contract,
    2 => Address::Pool,
    _ => return None,
  };
  take_id(bytes).map(kind)
}

fn take_id(bytes: &mut Unpacker<'_>) -> Option<[u8; 32]> {
  let (id, rest) = bytes.0.split_first_chunk()?;
  bytes.0 = rest;
  Some(*id)
}

/// Writes what is kept of transactions with events, in their order.
pub struct LifeWriter {
  blocks: BlockWriter,
  compressor: Compressor<'static>,
  // of the block that is not written yet
  waiting: Packer,
  first: u64,
  last: u64,
}

impl LifeWriter {
  pub fn create(folder: &Path, first_ledger: u32) -> Result<Self> {
    Ok(Self {
      blocks: BlockWriter::create(folder, Part::Lives, first_ledger)?,
      compressor: Compressor::new(LEVEL).map_err(Error::Zstd)?,
      waiting: Packer::default(),
      first: 0,
      last: 0,
    })
  }

  pub fn push(&mut self, lives: &StoredLives) -> Result<()> {
    let position = lives.position.number();
    if self.waiting.0.is_empty() {
      self.first = position;
      self.last = position;
    }
    self.waiting.number(position.wrapping_sub(self.last));
    lives.pack(&mut self.waiting);
    self.last = position;
    if self.waiting.0.len() >= BLOCK_BYTES {
      self.write_block()?;
    }
    Ok(())
  }

  fn write_block(&mut self) -> Result<()> {
    let waiting = std::mem::take(&mut self.waiting);
    let mut block = Packer::default();
    block.number(u64::try_from(waiting.0.len()).unwrap_or(u64::MAX));
    let compressed = self.compressor.compress(&waiting.0);
    block.0.extend(compressed.map_err(Error::Zstd)?);
    self.blocks.push(self.first, &block.0)
  }

  pub fn finish(mut self) -> Result<Seal> {
    if !self.waiting.0.is_empty() {
      self.write_block()?;
    }
    self.blocks.finish(&[])
  }
}

/// Reads them and fails unless each transaction comes after the one before.
#[derive(Debug)]
pub struct LifeReader {
  blocks: BlockReader,
}

impl LifeReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let blocks = BlockReader::open(folder, Part::Lives, first_ledger)?;
    Ok(Self { blocks })
  }

  pub fn blocks(&self) -> usize {
    self.blocks.blocks()
  }

  /// Where the first transaction of a block stands.
  pub fn start(&self, block: usize) -> Position {
    Position::from_number(self.blocks.key(block).unwrap_or(0))
  }

  pub fn stream(&self) -> impl Iterator<Item = Result<StoredLives>> {
    Items::new(self.blocks(), |block| self.lives(block))
  }

  pub fn lives(&self, block: usize) -> Result<Vec<StoredLives>> {
    let damaged = || self.blocks.damaged("holds lives that cannot be");
    let bytes = self.blocks.read(block)?;
    let mut bytes = Unpacker(&bytes);
    let size = bytes.number().filter(|size| *size <= LARGEST_BLOCK);
    let plain = decompress(bytes.0, size.ok_or_else(damaged)?).map_err(Error::Zstd)?;
    let first = self.blocks.key(block).unwrap_or(0);
    let next = self.blocks.key(block.saturating_add(1));
    lives_in(&plain, first, next).ok_or_else(damaged)
  }
}

// those of a block that starts at `first`, before the one that starts at `next`
fn lives_in(plain: &[u8], first: u64, next: Option<u64>) -> Option<Vec<StoredLives>> {
  let mut bytes = Unpacker(plain);
  let mut number = first;
  let mut found = Vec::new();
  while !bytes.0.is_empty() {
    let more: u64 = bytes.number()?;
    if (more == 0) != found.is_empty() {
      return None;
    }
    number = number.checked_add(more)?;
    let position = Position::from_number(number);
    found.push(StoredLives::unpack(position, &mut bytes)?);
  }
  next.is_none_or(|next| number < next).then_some(found)
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
pub mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::sample::{ledgers, some_ledgers};
  use proptest::prelude::*;

  type Mistake = fn(&mut Vec<StoredLives>);

  /// What a wrong file could say in place of the right one.
  pub const MISTAKES: [(&str, Mistake); 26] = [
    ("a lost line", |lives| {
      several(lives).events.pop();
    }),
    ("a lost transaction", |lives| {
      lives.remove(5);
    }),
    ("a lost end", |lives| {
      lives.pop();
    }),
    ("a line twice", |lives| {
      let events = &mut several(lives).events;
      events.insert(0, events[0].clone());
    }),
    ("a transaction twice", |lives| {
      lives.insert(5, lives[5].clone());
    }),
    ("a line too many", |lives| {
      let subject = Subject::Code([255; 32]);
      let event = LifeEvent::Extended { subject, until: 1 };
      lives[5].events.push(event);
    }),
    ("a transaction too many", |lives| {
      let mut last = lives[lives.len() - 1].clone();
      last.position.place += 1;
      lives.push(last);
    }),
    ("two lines swapped", |lives| {
      several(lives).events.swap(0, 1);
    }),
    ("two transactions swapped", |lives| lives.swap(5, 6)),
    ("two transactions at the place of the other", |lives| {
      let (one, other) = (lives[5].position, lives[6].position);
      lives.swap(5, 6);
      lives[5].position = one;
      lives[6].position = other;
    }),
    ("another ledger", |lives| {
      let last = lives.len() - 1;
      lives[last].position.ledger -= 1;
      lives[last].position.place += 1000;
    }),
    ("another place", |lives| {
      let last = lives.len() - 1;
      lives[last].position.place += 1;
    }),
    ("another hash", |lives| lives[5].hash[31] ^= 1),
    ("another source", |lives| {
      lives[5].source = Address::Account([255; 32]);
    }),
    ("another called contract", |lives| {
      calling(lives).called.as_mut().unwrap().0[31] ^= 1;
    }),
    ("another function", |lives| {
      calling(lives).called.as_mut().unwrap().1.push(b'x');
    }),
    ("no call", |lives| calling(lives).called = None),
    ("another until of a new code", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Uploaded { until, .. } = event else {
          return false;
        };
        *until ^= 1;
        true
      });
    }),
    ("another until of a new contract", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Created { until, .. } = event else {
          return false;
        };
        *until ^= 1;
        true
      });
    }),
    ("another until", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Extended { until, .. } = event else {
          return false;
        };
        *until ^= 1;
        true
      });
    }),
    ("extended in place of restored", |lives| {
      let mut alone = lives.iter_mut().filter(|lives| lives.events.len() == 1);
      let is_changed = alone.any(|lives| {
        let LifeEvent::Restored { subject, until } = lives.events[0] else {
          return false;
        };
        lives.events[0] = LifeEvent::Extended { subject, until };
        true
      });
      assert!(is_changed);
    }),
    ("another code", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Created { program, .. } = event else {
          return false;
        };
        *program = Program::Wasm([255; 32]);
        true
      });
    }),
    ("the codes of a change swapped", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Changed {
          program, before, ..
        } = event
        else {
          return false;
        };
        std::mem::swap(program, before);
        program != before
      });
    }),
    ("another tag", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Changed {
          before: Program::Reference { tag, .. },
          ..
        } = event
        else {
          return false;
        };
        tag.push(0);
        true
      });
    }),
    ("another deployer", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Created {
          deployer: Some(deployer),
          ..
        } = event
        else {
          return false;
        };
        *deployer = Address::Account([255; 32]);
        true
      });
    }),
    ("no deployer", |lives| {
      change_one(lives, |event| {
        let LifeEvent::Created { deployer, .. } = event else {
          return false;
        };
        deployer.take().is_some()
      });
    }),
  ];

  // the last one with several events
  fn several(lives: &mut [StoredLives]) -> &mut StoredLives {
    let mut lives = lives.iter_mut();
    lives.rfind(|lives| lives.events.len() > 1).unwrap()
  }

  // the last one that called a contract
  fn calling(lives: &mut [StoredLives]) -> &mut StoredLives {
    let mut lives = lives.iter_mut();
    lives.rfind(|lives| lives.called.is_some()).unwrap()
  }

  // the last event for which `change` finds something to do
  fn change_one(lives: &mut [StoredLives], change: fn(&mut LifeEvent) -> bool) {
    let events = lives.iter_mut().flat_map(|lives| &mut lives.events);
    assert!(events.rev().any(change));
  }

  /// Takes the last byte of a file away.
  pub fn cut(path: &Path) {
    let bytes = std::fs::read(path).unwrap();
    std::fs::write(path, &bytes[..bytes.len() - 1]).unwrap();
  }

  /// Writes a file about lives into a folder.
  pub fn write(folder: &Path, first_ledger: u32, lives: &[StoredLives]) {
    let mut writer = LifeWriter::create(folder, first_ledger).unwrap();
    for lives in lives {
      writer.push(lives).unwrap();
    }
    writer.finish().unwrap();
  }

  fn lives_of(ledgers: &[LedgerFacts]) -> Vec<StoredLives> {
    let mut lives = Vec::new();
    for ledger in ledgers {
      for (place, transaction) in (0..).zip(&ledger.transactions) {
        let position = Position {
          ledger: ledger.sequence,
          place,
        };
        lives.extend(StoredLives::of(position, transaction));
      }
    }
    lives
  }

  fn read(folder: &Folder) -> Result<Vec<StoredLives>> {
    LifeReader::open(folder.path(), 64_000)?.stream().collect()
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(12))]
    #[test]
    fn everything_comes_back_as_it_was(ledgers in ledgers()) {
      let folder = Folder::create();
      let lives = lives_of(&ledgers);
      write(folder.path(), 64_000, &lives);
      prop_assert_eq!(read(&folder).unwrap(), lives);
    }

    #[test]
    fn a_damaged_block_never_panics(
      ledgers in ledgers(),
      place in any::<prop::sample::Index>(),
      flip in 1u8..,
    ) {
      let mut plain = Packer::default();
      for lives in lives_of(&ledgers).iter().take(9) {
        plain.number(u8::from(!plain.0.is_empty()));
        lives.pack(&mut plain);
      }
      let mut plain = plain.0;
      if !plain.is_empty() {
        let place = place.index(plain.len());
        plain[place] ^= flip;
        let _ = lives_in(&plain, 7 << 32, None);
        let _ = lives_in(&plain[..place], 7 << 32, None);
      }
    }
  }

  #[test]
  fn transactions_in_another_order_are_refused() {
    let folder = Folder::create();
    let mut lives = lives_of(&some_ledgers());
    let last = lives[lives.len() - 1].position.ledger;
    let more = lives.clone().into_iter().map(|mut lives| {
      lives.position.ledger += last;
      lives
    });
    lives.extend(more);
    write(folder.path(), 64_000, &lives);
    let reader = LifeReader::open(folder.path(), 64_000).unwrap();
    assert!(reader.blocks() > 1);
    let end = reader.lives(0).unwrap().len();
    for place in [0, end / 2, end - 2, end - 1, end, lives.len() - 2] {
      let mut wrong = lives.clone();
      wrong.swap(place, place + 1);
      write(folder.path(), 64_000, &wrong);
      assert!(read(&folder).is_err(), "{place}");
    }
    write(folder.path(), 64_000, &lives);
    assert_eq!(read(&folder).unwrap(), lives);
  }
}
