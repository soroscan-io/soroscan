//! What segments say, in plain maps. It is the same however the ledgers are
//! cut into segments, so a merged one can be compared with its sources.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::history::arguments::{ArgumentReader, StoredCall};
use crate::history::blocks::Part;
use crate::history::days::{DaysReader, FlowDay, PairDay};
use crate::history::figures::{Figures, FiguresReader};
use crate::history::flows::Flow;
use crate::history::hashes::{HashEntry, HashReader};
use crate::history::lists::ListReader;
use crate::history::lives::{LifeReader, StoredLives};
use crate::history::manifest::{Manifest, Segment};
use crate::history::rows::{Position, ROWS_PER_BLOCK, RowReader, StoredRow};
use crate::history::sums::{Tally, Total};

/// Which day of what: the kind of line, its ids, the day.
type DayKey = (&'static str, [u32; 2], u32);

/// A number as high * 2^64 + low.
type Exact = (i128, u64);

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Said {
  pub figures: BTreeMap<u32, Figures>,
  /// How often a short hash stands for a ledger.
  pub hashes: BTreeMap<(HashEntry, u32), usize>,
  pub rows: BTreeMap<Position, StoredRow>,
  /// Id, row and note.
  pub accounts: BTreeSet<(u32, Position, u32)>,
  pub contracts: BTreeSet<(u32, Position, u32)>,
  pub tokens: BTreeSet<(u32, Position, u32)>,
  pub left_out: BTreeMap<u32, u64>,
  pub calls: BTreeMap<(u32, Position), StoredCall>,
  pub lives: BTreeMap<Position, StoredLives>,
  pub days: BTreeMap<DayKey, Vec<Exact>>,
}

/// What all segments of an index say together.
pub fn read_all(index: &Path) -> Said {
  let manifest = Manifest::existing(index).unwrap();
  join(manifest.segments.iter().map(|segment| read(index, segment)))
}

pub fn read(index: &Path, segment: &Segment) -> Said {
  let (folder, first) = (segment.folder(index), segment.first_ledger);
  let mut said = Said::default();
  let figures = FiguresReader::open(&folder, first).unwrap().all().unwrap();
  assert_eq!(
    first + u32::try_from(figures.len()).unwrap(),
    segment.last_ledger + 1
  );
  said.figures = (first..).zip(figures).collect();
  for entry in HashReader::open(&folder, first).unwrap().stream() {
    let entry = entry.unwrap();
    let key = (entry.with_ledger(0), first + entry.ledger());
    *said.hashes.entry(key).or_default() += 1;
  }
  let rows: Vec<StoredRow> = RowReader::open(&folder, first)
    .unwrap()
    .into_stream()
    .map(Result::unwrap)
    .collect();
  for call in ArgumentReader::open(&folder, first).unwrap().stream() {
    let (key, call) = call.unwrap();
    let row = &rows[usize::try_from(key.row).unwrap()];
    assert_eq!(row.called(), Some(key.contract));
    let key = (key.contract, row.position);
    assert_eq!(said.calls.insert(key, call), None);
  }
  if segment.has(Part::Lives) {
    for lives in LifeReader::open(&folder, first).unwrap().stream() {
      let lives = lives.unwrap();
      assert_eq!(said.lives.insert(lives.position, lives), None);
    }
  }
  let list = |part| ListReader::open(&folder, part, first).unwrap();
  let accounts = |row: &StoredRow| row.accounts().map(|id| Some((id?, 0)));
  let tokens = |row: &StoredRow| row.tokens().map(|id| Some((id?, 0)));
  let called = |row: &StoredRow| {
    let direct = |id| (id, row.shape.function.unwrap() * 2 + 1);
    [row.called().map(direct), None]
  };
  said.accounts = read_list(&list(Part::Accounts), &rows, accounts, &mut said.left_out);
  said.contracts = read_list(&list(Part::Contracts), &rows, called, &mut said.left_out);
  said.tokens = read_list(&list(Part::Tokens), &rows, tokens, &mut said.left_out);
  let days = DaysReader::open(&folder, first).unwrap();
  search_days(&days);
  said.days = read_days(&days);
  for row in rows {
    assert_eq!(said.rows.insert(row.position, row), None);
  }
  said
}

fn read_list(
  list: &ListReader,
  rows: &[StoredRow],
  standing: impl Fn(&StoredRow) -> [Option<(u32, u32)>; 2],
  left_out: &mut BTreeMap<u32, u64>,
) -> BTreeSet<(u32, Position, u32)> {
  let blocks: Vec<&[StoredRow]> = rows.chunks(ROWS_PER_BLOCK).collect();
  let mut found = BTreeSet::new();
  let mut singles = BTreeSet::new();
  for block in 0..list.blocks() {
    for group in list.groups(block).unwrap() {
      let id = group.id;
      if group.left_out > 0 {
        let known = left_out.insert(id, group.left_out.into());
        assert_eq!(known, None, "id {id} says twice what it left out");
      }
      for block in group.blocks {
        let before = found.len();
        for row in blocks[usize::try_from(block).unwrap()] {
          let own = standing(row).into_iter().flatten();
          found.extend(
            own
              .filter(|own| own.0 == id)
              .map(|(id, note)| (id, row.position, note)),
          );
        }
        assert!(
          found.len() > before,
          "id {id} does not stand in block {block}"
        );
      }
      for single in group.singles {
        let position = rows[usize::try_from(single.row).unwrap()].position;
        assert!(singles.insert((id, position, single.note)));
      }
    }
  }
  let mut in_rows = BTreeSet::new();
  for row in rows {
    let own = standing(row).into_iter().flatten();
    in_rows.extend(own.map(|(id, note)| (id, row.position, note)));
  }
  assert_eq!(found, in_rows, "a list misses a block");
  let whole = found.len() + singles.len();
  found.extend(singles);
  assert_eq!(
    found.len(),
    whole,
    "a list names a row that says it already"
  );
  found
}

fn flows_of(reader: &DaysReader) -> Vec<(FlowDay, Flow)> {
  let blocks = 0..reader.flow_blocks();
  let flows = blocks.flat_map(|block| reader.flow_block(block).unwrap());
  flows.collect()
}

// a search has to find the same lines as reading them all
fn search_days(reader: &DaysReader) {
  let tokens = reader.tokens().unwrap();
  for lines in tokens.chunk_by(|(one, _), (other, _)| one.token == other.token) {
    assert_eq!(reader.token(lines[0].0.token).unwrap(), lines);
  }
  let flows = flows_of(reader);
  for lines in flows.chunk_by(|(one, _), (other, _)| one.address == other.address) {
    assert_eq!(reader.flows(lines[0].0.address).unwrap(), lines);
  }
  let pairs = reader.pairs().unwrap();
  let ids = |key: &PairDay| (key.token, key.against);
  for lines in pairs.chunk_by(|(one, _), (other, _)| ids(one) == ids(other)) {
    let (one, other) = ids(&lines[0].0);
    assert_eq!(reader.pair(one, other).unwrap(), lines);
  }
}

fn read_days(reader: &DaysReader) -> BTreeMap<DayKey, Vec<Exact>> {
  let mut days = BTreeMap::new();
  let count = |count: u64| (0, count);
  let total = |total: Total| (total.high, total.low);
  let tally = |tally: &Tally| [count(tally.count), total(tally.total)];
  for (day, sums) in reader.network().unwrap() {
    let mut line = vec![
      total(sums.fees),
      count(sums.accounts_created),
      count(sums.accounts_removed),
    ];
    let counts = sums
      .transactions
      .iter()
      .chain(sums.operations.as_flattened());
    line.extend(counts.copied().map(count));
    assert_eq!(days.insert(("network", [0, 0], day), line), None);
  }
  for (key, sums) in reader.tokens().unwrap() {
    let mut line = vec![
      count(sums.trust_lines_added),
      count(sums.trust_lines_removed),
    ];
    line.extend(sums.tallies().into_iter().flat_map(tally));
    assert_eq!(days.insert(("token", [key.token, 0], key.day), line), None);
  }
  for (key, flow) in flows_of(reader) {
    let sums = flow.sums();
    let line = [sums.received, sums.sent, sums.fees]
      .iter()
      .flat_map(tally)
      .collect();
    assert_eq!(
      days.insert(("flow", [key.address, key.token], key.day), line),
      None
    );
  }
  for (key, sums) in reader.pairs().unwrap() {
    let [one, other] = sums.amounts.map(total);
    let line = vec![count(sums.trades), one, other];
    assert_eq!(
      days.insert(("pair", [key.token, key.against], key.day), line),
      None
    );
  }
  days
}

fn plus((high, low): Exact, (other_high, other_low): Exact) -> Exact {
  let lows = u128::from(low) + u128::from(other_low);
  let carried = i128::try_from(lows >> 64).unwrap();
  let low = u64::try_from(lows & u128::from(u64::MAX)).unwrap();
  (high + other_high + carried, low)
}

/// What several segments say together.
pub fn join(parts: impl IntoIterator<Item = Said>) -> Said {
  let mut all = Said::default();
  for part in parts {
    for (ledger, figures) in part.figures {
      assert_eq!(all.figures.insert(ledger, figures), None);
    }
    for (position, row) in part.rows {
      assert_eq!(all.rows.insert(position, row), None);
    }
    for (hash, count) in part.hashes {
      *all.hashes.entry(hash).or_default() += count;
    }
    all.accounts.extend(part.accounts);
    all.contracts.extend(part.contracts);
    all.tokens.extend(part.tokens);
    all.calls.extend(part.calls);
    all.lives.extend(part.lives);
    for (id, count) in part.left_out {
      *all.left_out.entry(id).or_default() += count;
    }
    for (key, line) in part.days {
      let known = all.days.remove(&key);
      let line = known.map_or(line.clone(), |known| {
        known
          .into_iter()
          .zip(line)
          .map(|(one, other)| plus(one, other))
          .collect()
      });
      all.days.insert(key, line);
    }
  }
  all
}
