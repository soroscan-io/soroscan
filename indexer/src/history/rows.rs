use std::fmt;
use std::path::Path;

use foldhash::HashMap;

use crate::error::Result;
use crate::history::blocks::{BlockReader, BlockWriter, Part};
use crate::history::coder::{AMOUNT_MODELS, Coder, Decoder, Encoder, NUMBER_MODELS, Odds, Survey};
use crate::history::file::Seal;
use crate::history::model::Kind;
use crate::history::number_list::NumberList;
use crate::history::packed::{Packer, Unpacker};
use crate::history::ranking::{RANK_MODELS, Ranking};
use crate::history::stream::{Items, for_blocks};

pub const ROWS_PER_BLOCK: usize = 512;
const SURVEYED_BLOCKS: usize = 512;

/// Place of a transaction in the chain: ledger, then place inside it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Position {
  pub ledger: u32,
  pub place: u32,
}

impl Position {
  /// Comes after every transaction.
  pub const END: Self = Self {
    ledger: u32::MAX,
    place: u32::MAX,
  };

  pub fn number(self) -> u64 {
    (u64::from(self.ledger) << 32) | u64::from(self.place)
  }

  pub fn from_number(number: u64) -> Self {
    Self {
      ledger: u32::try_from(number >> 32).unwrap_or(0),
      place: u32::try_from(number & u64::from(u32::MAX)).unwrap_or(0),
    }
  }
}

impl fmt::Display for Position {
  fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(out, "{}-{}", self.ledger, self.place)
  }
}

/// A row with ids in place of names. What few rows differ in stands in the
/// shape, which is stored once and pointed to.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StoredRow {
  pub position: Position,
  pub shape: Shape,
  pub source: u32,
  /// Only when the shape says that it stands separately.
  pub other: Option<u32>,
  /// Zero unless the shape says that the amount is known.
  pub sent: i128,
  pub received: i128,
}

impl StoredRow {
  /// Accounts that took part and stand in the row. Lists only name the block
  /// for them. An issuer, a new contract and an account that somebody called
  /// like a contract stand there without taking part.
  pub fn accounts(&self) -> [Option<u32>; 2] {
    let named = [Kind::ChangeTrust, Kind::CreateContract, Kind::ContractCall].map(Kind::code);
    let takes_part = self.shape.always && !named.contains(&self.shape.kind);
    let other = self
      .other
      .filter(|other| takes_part && *other != self.source);
    [Some(self.source), other]
  }

  /// The contract that the transaction itself called.
  pub fn called(&self) -> Option<u32> {
    if let Other::Contract(contract) = self.shape.other {
      return Some(contract);
    }
    None
  }

  pub fn tokens(&self) -> [Option<u32>; 2] {
    let sent = self.shape.sent.map(|side| side.token);
    let received = self.shape.received.map(|side| side.token);
    [sent, received.filter(|token| Some(*token) != sent)]
  }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Shape {
  /// `Kind::code`
  pub kind: u8,
  pub succeeded: bool,
  /// False for a row that is kept only because it is one of the newest.
  pub always: bool,
  pub operations: u32,
  pub other: Other,
  pub sent: Option<ShapeSide>,
  pub received: Option<ShapeSide>,
  pub function: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Other {
  #[default]
  Nobody,
  Source,
  /// In the row itself, because it differs from row to row.
  Separate,
  /// Few contracts take most of the calls and few pools most of the trades,
  /// so the shape names them.
  Contract(u32),
  Pool(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShapeSide {
  pub token: u32,
  pub amount: AmountForm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum AmountForm {
  Known,
  Unknown,
  TooLarge,
}

/// Ids are below these bounds, which are the lengths of the dictionaries.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Bounds {
  pub addresses: u32,
  pub tokens: u32,
  pub functions: u32,
}

/// What a reader needs before it can read a block of rows.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Tables {
  bounds: Bounds,
  addresses: Ranking<u32, NumberList>,
  shapes: Ranking<Shape>,
}

mod shape_models {
  use super::NUMBER_MODELS;
  pub const KIND: usize = 0;
  pub const SUCCEEDED: usize = KIND + 32;
  pub const ALWAYS: usize = SUCCEEDED + 32;
  pub const OTHER: usize = ALWAYS + 32;
  pub const FUNCTION: usize = OTHER + 8;
  pub const SENT: usize = FUNCTION + 1;
  pub const RECEIVED: usize = SENT + 5;
  pub const OPERATIONS: usize = RECEIVED + 5;
  pub const END: usize = OPERATIONS + NUMBER_MODELS;
}

mod models {
  use super::{AMOUNT_MODELS, Kind, NUMBER_MODELS, RANK_MODELS, shape_models};
  pub const SHAPE_FIELDS: usize = 0;
  // the row before tells much about the next one, such as which phase of the ledger it is in
  pub const SHAPE: usize = SHAPE_FIELDS + shape_models::END;
  pub const SOURCE: usize = SHAPE + RANK_MODELS * Kind::ALL.len();
  pub const OTHER: usize = SOURCE + RANK_MODELS * Kind::ALL.len();
  pub const LEDGER: usize = OTHER + RANK_MODELS * Kind::ALL.len();
  pub const FIRST_PLACE: usize = LEDGER + NUMBER_MODELS;
  pub const NEXT_PLACE: usize = FIRST_PLACE + NUMBER_MODELS;
  pub const REPEATED: usize = NEXT_PLACE + NUMBER_MODELS;
  pub const DISTANCE: usize = REPEATED + 2 * Kind::ALL.len();
  pub const AMOUNT: usize = DISTANCE + NUMBER_MODELS;
  pub const END: usize = AMOUNT + AMOUNT_MODELS;
}

const ROW_MODELS: usize = models::END;

/// Both directions: writes `shape`, or reads one and ignores it.
fn code_shape(
  coder: &mut impl Coder,
  base: usize,
  bounds: &Bounds,
  shape: &Shape,
) -> Option<Shape> {
  use shape_models as model;
  let at = |offset: usize| base.wrapping_add(offset);
  let kind = coder.symbol(at(model::KIND), 5, shape.kind.into());
  let kind = Kind::from_code(u8::try_from(kind).ok()?)?.code();
  let by_kind = |models: usize| at(models).wrapping_add(usize::from(kind));
  let succeeded = coder.bit(by_kind(model::SUCCEEDED), shape.succeeded);
  let always = coder.bit(by_kind(model::ALWAYS), shape.always);
  let operations = coder.number(at(model::OPERATIONS), shape.operations.into());
  let (form, id) = match shape.other {
    Other::Nobody => (0, 0),
    Other::Source => (1, 0),
    Other::Separate => (2, 0),
    Other::Contract(id) => (3, id),
    Other::Pool(id) => (4, id),
  };
  let other = match coder.symbol(at(model::OTHER), 3, form) {
    0 => Other::Nobody,
    1 => Other::Source,
    2 => Other::Separate,
    3 => Other::Contract(coder.below(bounds.addresses, id)),
    4 => Other::Pool(coder.below(bounds.addresses, id)),
    _ => return None,
  };
  let sent = code_side(coder, at(model::SENT), bounds, shape.sent)?;
  let received = code_side(coder, at(model::RECEIVED), bounds, shape.received)?;
  let has_function = coder.bit(at(model::FUNCTION), shape.function.is_some());
  let function = has_function.then(|| coder.below(bounds.functions, shape.function.unwrap_or(0)));
  Some(Shape {
    kind,
    succeeded,
    always,
    operations: u32::try_from(operations).ok()?,
    other,
    sent,
    received,
    function,
  })
}

fn code_side(
  coder: &mut impl Coder,
  base: usize,
  bounds: &Bounds,
  side: Option<ShapeSide>,
) -> Option<Option<ShapeSide>> {
  let form = match side.map(|side| side.amount) {
    None => 0,
    Some(AmountForm::Known) => 1,
    Some(AmountForm::Unknown) => 2,
    Some(AmountForm::TooLarge) => 3,
  };
  let amount = match coder.symbol(base, 2, form) {
    0 => return Some(None),
    1 => AmountForm::Known,
    2 => AmountForm::Unknown,
    _ => AmountForm::TooLarge,
  };
  let token = coder.below(bounds.tokens, side.map_or(0, |side| side.token));
  Some(Some(ShapeSide { token, amount }))
}

/// What the rows of a block have told so far.
struct Context {
  position: Position,
  kind: usize,
  amounts: Vec<i128>,
}

impl Context {
  fn new(start: Position) -> Self {
    Self {
      position: start,
      kind: 0,
      amounts: Vec::new(),
    }
  }
}

/// Both directions: writes `row`, or reads one and ignores it.
fn code_row(
  coder: &mut impl Coder,
  tables: &Tables,
  context: &mut Context,
  row: &StoredRow,
) -> Option<StoredRow> {
  let position = code_position(coder, context.position, row.position)?;
  let by_last_kind = context.kind.wrapping_mul(RANK_MODELS);
  let shape = tables.shapes.code(
    coder,
    models::SHAPE.wrapping_add(by_last_kind),
    Some(&row.shape),
  );
  let shape = match shape {
    Some(shape) => shape,
    None => code_shape(coder, models::SHAPE_FIELDS, &tables.bounds, &row.shape)?,
  };
  let kind = usize::from(shape.kind);
  let by_kind = kind.wrapping_mul(RANK_MODELS);
  let source = code_address(
    coder,
    tables,
    models::SOURCE.wrapping_add(by_kind),
    row.source,
  );
  let other = (shape.other == Other::Separate).then(|| {
    let models = models::OTHER.wrapping_add(by_kind);
    code_address(coder, tables, models, row.other.unwrap_or(0))
  });
  let known = |side: Option<ShapeSide>| side.is_some_and(|side| side.amount == AmountForm::Known);
  let models = models::REPEATED.wrapping_add(kind.wrapping_mul(2));
  let mut amount = |side, models, amount| {
    if known(side) {
      code_amount(coder, models, &mut context.amounts, amount)
    } else {
      Some(0)
    }
  };
  let sent = amount(shape.sent, models, row.sent)?;
  let received = amount(shape.received, models.wrapping_add(1), row.received)?;
  context.position = position;
  context.kind = kind;
  Some(StoredRow {
    position,
    shape,
    source,
    other,
    sent,
    received,
  })
}

fn code_position(coder: &mut impl Coder, last: Position, next: Position) -> Option<Position> {
  let ledgers = next.ledger.wrapping_sub(last.ledger);
  let ledgers = u32::try_from(coder.number(models::LEDGER, ledgers.into())).ok()?;
  if ledgers > 0 {
    let place = coder.number(models::FIRST_PLACE, next.place.into());
    return Some(Position {
      ledger: last.ledger.checked_add(ledgers)?,
      place: u32::try_from(place).ok()?,
    });
  }
  let gap = next.place.wrapping_sub(last.place);
  let gap = coder.number(models::NEXT_PLACE, gap.into());
  Some(Position {
    ledger: last.ledger,
    place: last.place.checked_add(u32::try_from(gap).ok()?)?,
  })
}

fn code_address(coder: &mut impl Coder, tables: &Tables, models: usize, id: u32) -> u32 {
  let ranked = tables.addresses.code(coder, models, Some(&id));
  ranked.unwrap_or_else(|| coder.below(tables.bounds.addresses, id))
}

// many programs send the same amount again and again, so a block remembers
// the amounts it had
fn code_amount(
  coder: &mut impl Coder,
  models: usize,
  seen: &mut Vec<i128>,
  amount: i128,
) -> Option<i128> {
  let distance = seen.iter().rev().position(|known| *known == amount);
  if coder.bit(models, distance.is_some()) {
    let distance = u64::try_from(distance.unwrap_or(0)).ok()?;
    let distance = usize::try_from(coder.number(models::DISTANCE, distance)).ok()?;
    let place = seen.len().checked_sub(distance)?.checked_sub(1)?;
    return seen.get(place).copied();
  }
  let amount = coder.amount(models::AMOUNT, amount)?;
  seen.push(amount);
  Some(amount)
}

impl Tables {
  fn code_block(
    &self,
    coder: &mut impl Coder,
    start: Position,
    rows: &[StoredRow],
  ) -> Option<Vec<StoredRow>> {
    let mut context = Context::new(start);
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
      out.push(code_row(coder, self, &mut context, row)?);
    }
    Some(out)
  }

  fn pack(&self) -> Vec<u8> {
    let mut encoder = Encoder::new(&Odds::even(HEAD_MODELS));
    self.code(&mut encoder);
    encoder.finish()
  }

  fn unpack(bytes: &[u8]) -> Option<Self> {
    let blank = Self {
      bounds: Bounds::default(),
      addresses: Ranking::empty(),
      shapes: Ranking::empty(),
    };
    blank.code(&mut Decoder::new(&Odds::even(HEAD_MODELS), bytes))
  }

  /// Both directions: writes `self`, or reads one and ignores it.
  fn code(&self, coder: &mut impl Coder) -> Option<Self> {
    let mut bound = |value: u32| u32::try_from(coder.number(0, value.into())).ok();
    let bounds = Bounds {
      addresses: bound(self.bounds.addresses)?,
      tokens: bound(self.bounds.tokens)?,
      functions: bound(self.bounds.functions)?,
    };
    let addresses = self.addresses.code_table(coder, 0, |coder, last, id| {
      let last = last.copied().unwrap_or(0);
      let gap = id.map_or(0, |id| id.wrapping_sub(last));
      let gap = coder.number(NUMBER_MODELS, gap.into());
      last.checked_add(u32::try_from(gap).ok()?)
    })?;
    let blank = StoredRow::default().shape;
    let shapes = self.shapes.code_table(coder, 0, |coder, _, shape| {
      code_shape(coder, 2 * NUMBER_MODELS, &bounds, shape.unwrap_or(&blank))
    })?;
    Some(Self {
      bounds,
      addresses,
      shapes,
    })
  }
}

const HEAD_MODELS: usize = 2 * NUMBER_MODELS + shape_models::END;

/// Counts how often addresses and shapes occur, which decides how they are
/// written.
#[derive(Default)]
struct Uses {
  rows: usize,
  addresses: HashMap<u32, u32>,
  shapes: HashMap<Shape, u32>,
}

impl Uses {
  fn add(&mut self, row: &StoredRow) {
    self.rows = self.rows.saturating_add(1);
    for address in [Some(row.source), row.other].into_iter().flatten() {
      let count = self.addresses.entry(address).or_default();
      *count = count.saturating_add(1);
    }
    let count = self.shapes.entry(row.shape).or_default();
    *count = count.saturating_add(1);
  }
}

/// Writes rows in rising order. `rows` is asked for them three times, because
/// what they have in common stands before them in the file.
pub fn write<I: Iterator<Item = Result<StoredRow>>>(
  folder: &Path,
  first_ledger: u32,
  bounds: Bounds,
  rows: impl Fn() -> I,
) -> Result<Seal> {
  let mut uses = Uses::default();
  for row in rows() {
    uses.add(&row?);
  }
  let tables = Tables {
    bounds,
    addresses: Ranking::new(uses.addresses),
    shapes: Ranking::new(uses.shapes),
  };

  let blocks = uses.rows.div_ceil(ROWS_PER_BLOCK);
  let every = blocks.div_ceil(SURVEYED_BLOCKS).max(1);
  let start_of = |block: &[StoredRow]| {
    block
      .first()
      .map_or(Position::default(), |row| row.position)
  };
  let mut survey = Survey::new(ROW_MODELS);
  for_blocks(rows(), ROWS_PER_BLOCK, |number, block| {
    if number.is_multiple_of(every) {
      tables.code_block(&mut survey, start_of(block), block);
    }
    Ok(())
  })?;
  let odds = survey.odds();

  let mut out = BlockWriter::create(folder, Part::Rows, first_ledger)?;
  for_blocks(rows(), ROWS_PER_BLOCK, |_, block| {
    let start = start_of(block);
    let mut encoder = Encoder::new(&odds);
    tables.code_block(&mut encoder, start, block);
    out.push(start.number(), &encoder.finish())
  })?;
  let mut head = Packer::default();
  head.number(u64::try_from(uses.rows).unwrap_or(u64::MAX));
  head.bytes(&tables.pack());
  head.bytes(&odds.pack());
  out.finish(&head.0)
}

#[derive(Debug)]
pub struct RowReader {
  blocks: BlockReader,
  rows: usize,
  tables: Tables,
  odds: Odds,
}

impl RowReader {
  pub fn open(folder: &Path, first_ledger: u32) -> Result<Self> {
    let mut blocks = BlockReader::open(folder, Part::Rows, first_ledger)?;
    let head = blocks.take_head(); // several megabytes when many addresses have a rank
    let mut head = Unpacker(&head);
    let mut read = || {
      let rows = head.number()?;
      let tables = Tables::unpack(head.bytes()?)?;
      Some((rows, tables, Odds::unpack(ROW_MODELS, head.bytes()?)))
    };
    let Some((rows, tables, odds)) = read() else {
      return Err(blocks.damaged("has an unknown head"));
    };
    Ok(Self {
      blocks,
      rows,
      tables,
      odds,
    })
  }

  pub fn rows(&self) -> usize {
    self.rows
  }

  pub fn blocks(&self) -> usize {
    self.blocks.blocks()
  }

  /// The ids in rows are below these.
  pub fn bounds(&self) -> Bounds {
    self.tables.bounds
  }

  /// All rows in order.
  pub fn into_stream(self) -> impl Iterator<Item = Result<StoredRow>> {
    Items::new(self.blocks(), move |block| self.block(block))
  }

  /// The rows of a block. The first one has the number of the block times
  /// `ROWS_PER_BLOCK`.
  pub fn block(&self, block: usize) -> Result<Vec<StoredRow>> {
    let bytes = self.blocks.read(block)?;
    let start = Position::from_number(self.blocks.key(block).unwrap_or(0));
    let before = block.saturating_mul(ROWS_PER_BLOCK);
    let rows = self.rows.saturating_sub(before).min(ROWS_PER_BLOCK);
    let blank = vec![StoredRow::default(); rows];
    let mut decoder = Decoder::new(&self.odds, &bytes);
    self
      .tables
      .code_block(&mut decoder, start, &blank)
      .ok_or_else(|| self.blocks.damaged("holds a row that cannot be"))
  }

  /// How many rows stand before this position.
  pub fn rows_before(&self, position: Position) -> Result<usize> {
    let Some(block) = self.blocks.blocks_below(position.number()).checked_sub(1) else {
      return Ok(0);
    };
    let rows = self.block(block)?;
    let inside = rows.partition_point(|row| row.position < position);
    let before = block.saturating_mul(ROWS_PER_BLOCK);
    Ok(before.saturating_add(inside))
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use crate::history::file::tests::Folder;
  use proptest::prelude::*;

  const BOUNDS: Bounds = Bounds {
    addresses: 90_000,
    tokens: 500,
    functions: 40,
  };

  fn side() -> impl Strategy<Value = Option<ShapeSide>> {
    let amount = prop_oneof![
      8 => Just(AmountForm::Known),
      1 => Just(AmountForm::Unknown),
      1 => Just(AmountForm::TooLarge),
    ];
    let token = prop_oneof![0u32..3, 0..BOUNDS.tokens];
    prop::option::of((token, amount).prop_map(|(token, amount)| ShapeSide { token, amount }))
  }

  fn other() -> impl Strategy<Value = Other> {
    prop_oneof![
      Just(Other::Nobody),
      Just(Other::Source),
      Just(Other::Separate),
      (0..BOUNDS.addresses).prop_map(Other::Contract),
      (0..BOUNDS.addresses).prop_map(Other::Pool),
    ]
  }

  prop_compose! {
    fn shape()(
      kind in 0..24u8,
      flags in any::<[bool; 2]>(),
      operations in prop_oneof![1u32..3, any::<u32>()],
      other in other(),
      sent in side(),
      received in side(),
      function in prop::option::of(0..BOUNDS.functions),
    ) -> Shape {
      let [succeeded, always] = flags;
      Shape { kind, succeeded, always, operations, other, sent, received, function }
    }
  }

  fn amount() -> impl Strategy<Value = i128> {
    prop_oneof![Just(5_000_000i128), 0i128..100, any::<i128>()]
  }

  prop_compose! {
    fn row()(
      ledgers in prop_oneof![3 => Just(0u32), 1 => 1u32..300],
      place in 1u32..50,
      shape in shape(),
      source in prop_oneof![0u32..5, 0..BOUNDS.addresses],
      other in 0..BOUNDS.addresses,
      amounts in (amount(), amount()),
    ) -> StoredRow {
      let known = |side: Option<ShapeSide>, amount| match side {
        Some(ShapeSide { amount: AmountForm::Known, .. }) => amount,
        _ => 0,
      };
      StoredRow {
        // steps for now; `rows` adds them up
        position: Position { ledger: ledgers, place },
        shape,
        source,
        other: (shape.other == Other::Separate).then_some(other),
        sent: known(shape.sent, amounts.0),
        received: known(shape.received, amounts.1),
      }
    }
  }

  fn rows() -> impl Strategy<Value = Vec<StoredRow>> {
    prop::collection::vec(row(), 0..1800).prop_map(|mut rows| {
      let mut last = Position {
        ledger: 64_000,
        place: 0,
      };
      for row in &mut rows {
        let step = row.position;
        last = if step.ledger > 0 {
          Position {
            ledger: last.ledger + step.ledger,
            place: step.place,
          }
        } else {
          Position {
            place: last.place + step.place,
            ..last
          }
        };
        row.position = last;
      }
      rows
    })
  }

  proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]
    #[test]
    fn rows_come_back_in_order(rows in rows(), place in any::<prop::sample::Index>()) {
      let folder = Folder::create();
      write(folder.path(), 64_000, BOUNDS, || rows.iter().cloned().map(Ok)).unwrap();
      let reader = RowReader::open(folder.path(), 64_000).unwrap();
      prop_assert_eq!(reader.rows(), rows.len());
      let mut found = Vec::new();
      for block in 0..reader.blocks() {
        found.extend(reader.block(block).unwrap());
      }
      prop_assert_eq!(&found, &rows);

      if !rows.is_empty() {
        let place = place.index(rows.len());
        let position = rows[place].position;
        prop_assert_eq!(reader.rows_before(position).unwrap(), place);
        let next = Position { place: position.place + 1, ..position };
        prop_assert_eq!(reader.rows_before(next).unwrap(), place + 1);
      }
    }
  }
}
