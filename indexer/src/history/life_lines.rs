use std::io::{BufWriter, Write};
use std::path::Path;

use crate::args::hex;
use crate::error::Result;
use crate::history::blocks::Part;
use crate::history::coverage::covering;
use crate::history::csv;
use crate::history::file::at;
use crate::history::lives::{LifeReader, StoredLives};
use crate::history::manifest::Manifest;
use crate::history::model::{Address, LifeEvent, Program, Subject};

/// Prints what happened to contracts and codes in these ledgers, and how many
/// lines there are to the log.
pub fn print(folder: &Path, first: u32, last: u32) -> Result<()> {
  let mut out = BufWriter::with_capacity(1 << 20, std::io::stdout().lock());
  let lines = write(folder, first, last, &mut out)?;
  out.flush().map_err(at(Path::new("standard output")))?;
  eprintln!("history: {lines} lines about contracts and codes");
  Ok(())
}

/// Writes a line for each event and tells how many there were:
/// `ledger,place,hash,what,subject,code,before,until,source,called,function,deployer`,
/// in the order of the ledger. Hashes and codes are in hex, and what does not
/// apply is empty.
pub fn write(folder: &Path, first: u32, last: u32, out: &mut impl Write) -> Result<u64> {
  let manifest = Manifest::existing(folder)?;
  let segments = covering(&manifest, first, last)?.iter();
  let mut lines = 0u64;
  for segment in segments.filter(|segment| segment.has(Part::Lives)) {
    for lives in segment.open(folder, LifeReader::open)?.stream() {
      let lives = lives?;
      if !(first..=last).contains(&lives.position.ledger) {
        continue;
      }
      for event in &lives.events {
        let written = out.write_all(&line(&lives, event));
        written.map_err(at(Path::new("standard output")))?;
        lines = lines.saturating_add(1);
      }
    }
  }
  Ok(lines)
}

/// The columns that differ between the events of a transaction.
#[derive(Default)]
pub struct Columns<'a> {
  pub what: &'static str,
  pub subject: String,
  pub code: Option<&'a Program>,
  pub before: Option<&'a Program>,
  pub until: Option<u32>,
  pub deployer: Option<Address>,
}

impl<'a> Columns<'a> {
  pub fn of(event: &'a LifeEvent) -> Self {
    match event {
      LifeEvent::Uploaded { code, until } => Self {
        what: "uploaded",
        subject: hex(code),
        until: Some(*until),
        ..Self::default()
      },
      LifeEvent::Created {
        contract,
        program,
        until,
        deployer,
      } => Self {
        what: "created",
        subject: contract_name(contract),
        code: Some(program),
        until: Some(*until),
        deployer: *deployer,
        ..Self::default()
      },
      LifeEvent::Changed {
        contract,
        program,
        before,
      } => Self {
        what: "changed",
        subject: contract_name(contract),
        code: Some(program),
        before: Some(before),
        ..Self::default()
      },
      LifeEvent::Restored { subject, until } => Self {
        what: "restored",
        subject: subject_name(subject),
        until: Some(*until),
        ..Self::default()
      },
      LifeEvent::Extended { subject, until } => Self {
        what: "extended",
        subject: subject_name(subject),
        until: Some(*until),
        ..Self::default()
      },
    }
  }
}

fn contract_name(contract: &[u8; 32]) -> String {
  Address::Contract(*contract).to_string()
}

fn subject_name(subject: &Subject) -> String {
  match subject {
    Subject::Contract(contract) => contract_name(contract),
    Subject::Code(code) => hex(code),
  }
}

/// A hash in hex, `token` or `OWNER:TAG`. A tag has the bytes that its owner
/// gave, so this is not always text.
pub fn program_name(program: &Program) -> Vec<u8> {
  match program {
    Program::Wasm(code) => hex(code).into_bytes(),
    Program::Token => b"token".to_vec(),
    Program::Reference { owner, tag } => {
      let mut name = format!("{owner}:").into_bytes();
      name.extend(tag);
      name
    }
  }
}

fn line(lives: &StoredLives, event: &LifeEvent) -> Vec<u8> {
  let Columns {
    what,
    subject,
    code,
    before,
    until,
    deployer,
  } = Columns::of(event);
  let (position, hash) = (lives.position, hex(&lives.hash));
  let mut line = format!(
    "{},{},{hash},{what},{subject},",
    position.ledger, position.place
  )
  .into_bytes();
  for program in [code, before] {
    if let Some(program) = program {
      csv::field(&mut line, &program_name(program));
    }
    line.push(b',');
  }
  let text = |value: Option<String>| value.unwrap_or_default();
  let until = text(until.map(|until| until.to_string()));
  line.extend(format!("{until},{},", lives.source).as_bytes());
  if let Some((contract, function)) = &lives.called {
    line.extend(format!("{},", contract_name(contract)).as_bytes());
    csv::field(&mut line, function);
  } else {
    line.push(b',');
  }
  let deployer = text(deployer.map(|deployer| deployer.to_string()));
  line.extend(format!(",{deployer}\n").as_bytes());
  line
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use crate::history::ledger::LedgerFacts;
  use crate::history::rows::Position;
  use crate::history::sample::{ledgers, some_ledgers, store, without_lives};
  use proptest::prelude::*;

  fn found(folder: &Folder, first: u32, last: u32) -> Result<(String, u64)> {
    let mut out = Vec::new();
    let lines = write(folder.path(), first, last, &mut out)?;
    Ok((String::from_utf8_lossy(&out).into_owned(), lines))
  }

  // the simplest way to list them
  fn wanted(ledgers: &[LedgerFacts], first: u32, last: u32) -> (String, u64) {
    let mut out = Vec::new();
    let mut lines = 0;
    let inside = |ledger: &&LedgerFacts| (first..=last).contains(&ledger.sequence);
    for ledger in ledgers.iter().filter(inside) {
      for (place, transaction) in (0..).zip(&ledger.transactions) {
        let position = Position {
          ledger: ledger.sequence,
          place,
        };
        for event in &transaction.lives {
          let lives = StoredLives::of(position, transaction).unwrap();
          out.extend(line(&lives, event));
          lines += 1;
        }
      }
    }
    (String::from_utf8_lossy(&out).into_owned(), lines)
  }

  #[test]
  fn a_line_has_twelve_columns() {
    let account = Address::Account([1; 32]);
    let owner = Address::Contract([2; 32]);
    let mut lives = StoredLives {
      position: Position {
        ledger: 50_457_427,
        place: 186,
      },
      hash: [0xab; 32],
      source: account,
      called: None,
      events: Vec::new(),
    };
    let (contract, code) = ([2; 32], [0xcd; 32]);
    let reference = |tag: &[u8]| Program::Reference {
      owner,
      tag: tag.to_vec(),
    };
    let start = format!("50457427,186,{},", "ab".repeat(32));
    let code_name = "cd".repeat(32);
    let end = format!("{account},,,");
    for (event, wanted) in [
      (
        LifeEvent::Uploaded { code, until: 7 },
        format!("uploaded,{code_name},,,7,{end}"),
      ),
      (
        LifeEvent::Created {
          contract,
          program: Program::Wasm(code),
          until: 7,
          deployer: Some(account),
        },
        format!("created,{owner},{code_name},,7,{end}{account}"),
      ),
      (
        LifeEvent::Created {
          contract,
          program: Program::Token,
          until: 7,
          deployer: None,
        },
        format!("created,{owner},token,,7,{end}"),
      ),
      (
        LifeEvent::Changed {
          contract,
          program: reference(b"v2"),
          before: reference(b"a,\"b"),
        },
        format!("changed,{owner},{owner}:v2,\"{owner}:a,\"\"b\",,{end}"),
      ),
      (
        LifeEvent::Restored {
          subject: Subject::Contract(contract),
          until: 7,
        },
        format!("restored,{owner},,,7,{end}"),
      ),
      (
        LifeEvent::Extended {
          subject: Subject::Code(code),
          until: 7,
        },
        format!("extended,{code_name},,,7,{end}"),
      ),
    ] {
      let found = String::from_utf8(line(&lives, &event)).unwrap();
      assert_eq!(found, format!("{start}{wanted}\n"));
    }
    let event = LifeEvent::Extended {
      subject: Subject::Code(code),
      until: 7,
    };
    for (function, wanted) in [("bump", "bump"), ("", "\"\""), ("a,b", "\"a,b\"")] {
      lives.called = Some((contract, function.as_bytes().to_vec()));
      let found = String::from_utf8(line(&lives, &event)).unwrap();
      let end = format!(",{account},{owner},{wanted},\n");
      assert!(found.ends_with(&end), "{found}");
    }
  }

  #[test]
  fn segments_leave_no_seam() {
    let mut ledgers = some_ledgers();
    let middle = ledgers.len() / 2;
    without_lives(&mut ledgers[middle]);
    let (first, others) = ledgers.split_at(middle);
    let (without, last) = others.split_at(1);
    for separate in [false, true] {
      let folder = Folder::create();
      store(folder.path(), &[first, without, last], separate);
      let [start, end] = [&ledgers[0], &ledgers[ledgers.len() - 1]].map(|ledger| ledger.sequence);
      let whole = found(&folder, start, end).unwrap();
      assert_eq!(whole, wanted(&ledgers, start, end));
      assert!(whole.1 > 100, "{}", whole.1);
      for ledger in start..=end {
        let one = found(&folder, ledger, ledger).unwrap();
        assert_eq!(one, wanted(&ledgers, ledger, ledger));
      }
      assert!(found(&folder, start, end + 1).is_err());
    }
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]
    #[test]
    fn any_range_gives_what_its_ledgers_say(
      ledgers in ledgers(),
      separate in any::<bool>(),
      ends in any::<[prop::sample::Index; 2]>(),
    ) {
      let folder = Folder::create();
      let (one, other) = ledgers.split_at(ledgers.len() / 3);
      store(folder.path(), &[one, other], separate);
      let mut ends = ends.map(|end| ledgers[end.index(ledgers.len())].sequence);
      ends.sort_unstable();
      let [first, last] = ends;
      prop_assert_eq!(found(&folder, first, last).unwrap(), wanted(&ledgers, first, last));
    }
  }
}
