/// An entropy coder seen from both directions: one description of a record
/// writes it and reads it, so the two can never disagree. Writing returns the
/// value it was given; reading ignores the given value and returns the stored
/// one.
///
/// `bit` is for choices whose odds are known, each with a model of its own
/// that learns as it goes. `below` is for values that are all as likely.
pub trait Coder {
  fn bit(&mut self, model: usize, bit: bool) -> bool;

  /// A number below `bound`, which is at most 2^16.
  fn below_small(&mut self, bound: u32, value: u32) -> u32;

  /// A number below `bound`. A bound of zero counts as one.
  fn below(&mut self, bound: u32, value: u32) -> u32 {
    let last = bound.saturating_sub(1);
    let low_width = bit_length(last.into()).saturating_sub(16);
    let high = self.below_small((last >> low_width).wrapping_add(1), value >> low_width);
    let low = self.raw(low_width, u64::from(value) & mask(low_width));
    (high << low_width) | u32::try_from(low).unwrap_or(0)
  }

  /// The lowest `width` bits of a value, at most 64.
  fn raw(&mut self, width: u32, value: u64) -> u64 {
    let mut left = width;
    let mut out = 0;
    while left > 0 {
      let step = left.min(16);
      left = left.saturating_sub(step);
      let part = u32::try_from((value >> left) & mask(step)).unwrap_or(0);
      out = (out << step) | u64::from(self.below_small(1 << step, part));
    }
    out
  }

  /// Any 128 bits.
  fn wide(&mut self, value: u128) -> u128 {
    let [low, high] = halves(value);
    (u128::from(self.raw(64, high)) << 64) | u128::from(self.raw(64, low))
  }

  /// A number below 2^width with odds of its own. Uses 2^width models.
  fn symbol(&mut self, models: usize, width: u32, value: u32) -> u32 {
    let mut node = 1u32;
    for shift in (0..width).rev() {
      let model = models.wrapping_add(usize::try_from(node).unwrap_or(0));
      let bit = self.bit(model, (value >> shift) & 1 == 1);
      node = (node << 1) | u32::from(bit);
    }
    node ^ (1 << width)
  }

  /// Any number, where small ones are more likely. Uses `NUMBER_MODELS`.
  fn number(&mut self, models: usize, value: u64) -> u64 {
    let length = self.symbol(models, NUMBER_WIDTH, bit_length(value));
    // the highest bit follows from the length, and the one below it leans to zero
    let Some(below) = length.checked_sub(2) else {
      return length.into();
    };
    let second_model = models
      .wrapping_add(1 << NUMBER_WIDTH)
      .wrapping_add(usize::try_from(length).unwrap_or(0));
    let second = self.bit(second_model, (value >> below.min(63)) & 1 == 1);
    let head = 2 | u64::from(second);
    (head << below.min(62)) | self.raw(below.min(62), value & mask(below))
  }

  /// A number of either sign, where those near zero are more likely.
  fn signed(&mut self, models: usize, value: i64) -> i64 {
    let folded = (value << 1) ^ (value >> 63);
    let folded = self.number(models, u64::from_le_bytes(folded.to_le_bytes()));
    let half = i64::from_le_bytes((folded >> 1).to_le_bytes());
    if folded & 1 == 1 { !half } else { half }
  }

  /// An amount of a token. People prefer round ones, so the zeros at its end
  /// are written as a number. None when what was read is no amount. Uses
  /// `AMOUNT_MODELS`.
  fn amount(&mut self, models: usize, value: i128) -> Option<i128> {
    let models = |offset: usize| models.wrapping_add(offset);
    let (mut digits, mut zeros) = (value.unsigned_abs(), 0u32);
    while digits != 0 && digits.is_multiple_of(10) {
      digits /= 10;
      zeros = zeros.saturating_add(1);
    }
    let negative = self.bit(models(NEGATIVE), value < 0);
    let zeros = self.symbol(models(ZEROS), ZEROS_WIDTH, zeros);
    let low_models = if zeros == 0 { LOW_DIGITS } else { ROUND_DIGITS };
    let [low, high] = halves(digits);
    let mut digits: u128 = self.number(models(low_models), low).into();
    if self.bit(models(WIDE), high != 0) {
      digits |= u128::from(self.number(models(HIGH_DIGITS), high)) << 64;
    }
    let size = digits.checked_mul(10u128.checked_pow(zeros)?)?;
    if negative {
      0i128.checked_sub_unsigned(size)
    } else {
      i128::try_from(size).ok()
    }
  }
}

fn halves(value: u128) -> [u64; 2] {
  let low = u64::try_from(value & u128::from(u64::MAX)).unwrap_or(0);
  let high = u64::try_from(value >> 64).unwrap_or(0);
  [low, high]
}

const NUMBER_WIDTH: u32 = 7;
/// Models that one `number` needs: its length, and one more bit per length.
pub const NUMBER_MODELS: usize = (1 << NUMBER_WIDTH) + 65;

// an amount has at most 39 digits
const ZEROS_WIDTH: u32 = 6;
const NEGATIVE: usize = 0;
const WIDE: usize = 1;
const ZEROS: usize = 2;
const LOW_DIGITS: usize = ZEROS + (1 << ZEROS_WIDTH);
const ROUND_DIGITS: usize = LOW_DIGITS + NUMBER_MODELS;
const HIGH_DIGITS: usize = ROUND_DIGITS + NUMBER_MODELS;
pub const AMOUNT_MODELS: usize = HIGH_DIGITS + NUMBER_MODELS;

fn bit_length(value: u64) -> u32 {
  64u32.wrapping_sub(value.leading_zeros())
}

fn mask(width: u32) -> u64 {
  1u64
    .checked_shl(width)
    .map_or(u64::MAX, |bound| bound.wrapping_sub(1))
}

const PROBABILITY_BITS: u32 = 15;
const CERTAIN: u16 = 1 << PROBABILITY_BITS;
const LEARNING_RATE: u32 = 5;
const LOW_RANGE: u32 = 1 << 24;

/// The odds each model starts a block with, one byte each: how likely the bit
/// is 0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Odds(pub Vec<u8>);

impl Odds {
  fn models(&self) -> Vec<u16> {
    // the middle of the range each byte stands for, so nothing is impossible
    let start = |odds: &u8| (u16::from(*odds) << 7) | (1 << 6);
    self.0.iter().map(start).collect()
  }
}

const UNUSED: u8 = 128;

impl Odds {
  pub fn even(models: usize) -> Self {
    Self(vec![UNUSED; models])
  }

  /// Most models of a file are never used, so only the others take room.
  pub fn pack(&self) -> Vec<u8> {
    let mut encoder = Encoder::new(&Self(vec![UNUSED; 2]));
    self.code(&mut encoder);
    encoder.finish()
  }

  pub fn unpack(models: usize, bytes: &[u8]) -> Self {
    let mut decoder = Decoder::new(&Self(vec![UNUSED; 2]), bytes);
    Self::even(models).code(&mut decoder)
  }

  fn code(&self, coder: &mut impl Coder) -> Self {
    let mut used = false;
    let mut item = |odds: &u8| {
      used = coder.bit(usize::from(used), *odds != UNUSED);
      let value = u64::from(*odds);
      if used {
        u8::try_from(coder.raw(8, value)).unwrap_or(UNUSED)
      } else {
        UNUSED
      }
    };
    Self(self.0.iter().map(&mut item).collect())
  }
}

fn learn(probability: &mut u16, bit: bool) {
  *probability = if bit {
    probability.wrapping_sub(*probability >> LEARNING_RATE)
  } else {
    probability.wrapping_add(CERTAIN.wrapping_sub(*probability) >> LEARNING_RATE)
  };
}

fn split(range: u32, probability: u16) -> u32 {
  (range >> PROBABILITY_BITS).wrapping_mul(probability.into())
}

/// Counts what a coder would see, to find the odds for a file before it is
/// written.
pub struct Survey(Vec<[u32; 2]>);

impl Survey {
  pub fn new(models: usize) -> Self {
    Self(vec![[0, 0]; models])
  }

  pub fn odds(&self) -> Odds {
    Odds(self.0.iter().map(|counts| odds_of(*counts)).collect())
  }
}

fn odds_of([zeros, ones]: [u32; 2]) -> u8 {
  let (zeros, ones) = (u64::from(zeros), u64::from(ones));
  let zeros = zeros.saturating_mul(512).saturating_add(256);
  let all = zeros
    .saturating_add(ones.saturating_mul(512))
    .saturating_add(256);
  let odds = zeros.saturating_mul(256).checked_div(all);
  odds
    .and_then(|odds| u8::try_from(odds).ok())
    .unwrap_or(u8::MAX)
}

impl Coder for Survey {
  fn bit(&mut self, model: usize, bit: bool) -> bool {
    if let Some([zeros, ones]) = self.0.get_mut(model) {
      let count = if bit { ones } else { zeros };
      *count = count.saturating_add(1);
    }
    bit
  }

  fn below_small(&mut self, _: u32, value: u32) -> u32 {
    value
  }
}

/// Writes one block.
pub struct Encoder {
  low: u64,
  range: u32,
  held: u8,
  // bytes that wait because a carry could still change them
  waiting: usize,
  out: Vec<u8>,
  models: Vec<u16>,
}

impl Encoder {
  pub fn new(odds: &Odds) -> Self {
    Self {
      low: 0,
      range: u32::MAX,
      held: 0,
      waiting: 0,
      out: Vec::new(),
      models: odds.models(),
    }
  }

  fn normalize(&mut self) {
    while self.range < LOW_RANGE {
      self.range <<= 8;
      self.shift();
    }
  }

  fn shift(&mut self) {
    let [_, _, _, top, carry, ..] = self.low.to_le_bytes();
    if top == u8::MAX && carry == 0 {
      self.waiting = self.waiting.wrapping_add(1);
    } else {
      self.out.push(self.held.wrapping_add(carry));
      let filler = u8::MAX.wrapping_add(carry);
      self.out.extend(std::iter::repeat_n(filler, self.waiting));
      self.waiting = 0;
      self.held = top;
    }
    self.low = (self.low << 8) & u64::from(u32::MAX);
  }

  pub fn finish(mut self) -> Vec<u8> {
    self.shorten();
    for _ in 0..5 {
      self.shift();
    }
    // reading past the end gives zeros, so zeros at the end say nothing
    while self.out.last() == Some(&0) {
      self.out.pop();
    }
    // the first byte is the empty one that was held at the start
    if !self.out.is_empty() {
      self.out.remove(0);
    }
    self.out
  }

  // any value in the last range will do; take the one with most zeros at its end
  fn shorten(&mut self) {
    let end = self.low.wrapping_add(self.range.into());
    for width in [24, 16, 8] {
      let rounded = self.low.wrapping_add(mask(width)) & !mask(width);
      if rounded < end {
        self.low = rounded;
        return;
      }
    }
  }
}

impl Coder for Encoder {
  fn bit(&mut self, model: usize, bit: bool) -> bool {
    let Some(probability) = self.models.get_mut(model) else {
      return bit;
    };
    let bound = split(self.range, *probability);
    learn(probability, bit);
    if bit {
      self.low = self.low.wrapping_add(bound.into());
      self.range = self.range.wrapping_sub(bound);
    } else {
      self.range = bound;
    }
    self.normalize();
    bit
  }

  fn below_small(&mut self, bound: u32, value: u32) -> u32 {
    self.range = self.range.checked_div(bound).unwrap_or(self.range);
    let start = u64::from(self.range).wrapping_mul(value.into());
    self.low = self.low.wrapping_add(start);
    self.normalize();
    value
  }
}

/// Reads one block. Damaged input gives wrong values, never a panic, so what
/// it returns has to be checked like any other input.
pub struct Decoder<'a> {
  range: u32,
  code: u32,
  input: std::slice::Iter<'a, u8>,
  models: Vec<u16>,
}

impl<'a> Decoder<'a> {
  pub fn new(odds: &Odds, input: &'a [u8]) -> Self {
    let mut decoder = Self {
      range: u32::MAX,
      code: 0,
      input: input.iter(),
      models: odds.models(),
    };
    for _ in 0..4 {
      decoder.take_byte();
    }
    decoder
  }

  fn take_byte(&mut self) {
    let byte = self.input.next().copied().unwrap_or(0);
    self.code = (self.code << 8) | u32::from(byte);
  }

  fn normalize(&mut self) {
    while self.range < LOW_RANGE {
      self.range <<= 8;
      self.take_byte();
    }
  }
}

impl Coder for Decoder<'_> {
  fn bit(&mut self, model: usize, _: bool) -> bool {
    let Some(probability) = self.models.get_mut(model) else {
      return false;
    };
    let bound = split(self.range, *probability);
    let bit = self.code >= bound;
    learn(probability, bit);
    if bit {
      self.code = self.code.wrapping_sub(bound);
      self.range = self.range.wrapping_sub(bound);
    } else {
      self.range = bound;
    }
    self.normalize();
    bit
  }

  fn below_small(&mut self, bound: u32, _: u32) -> u32 {
    self.range = self.range.checked_div(bound).unwrap_or(self.range);
    let value = self.code.checked_div(self.range).unwrap_or(0);
    let value = value.min(bound.saturating_sub(1));
    self.code = self.code.wrapping_sub(self.range.wrapping_mul(value));
    self.normalize();
    value
  }
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  const MODELS: usize = 1000;

  #[derive(Debug, Clone, PartialEq)]
  enum Step {
    Bit(usize, bool),
    Below(u32, u32),
    Raw(u32, u64),
    Wide(u128),
    Symbol(u32),
    Number(u64),
    Signed(i64),
    Amount(i128),
  }

  fn code(coder: &mut impl Coder, step: &Step) -> Step {
    match *step {
      Step::Bit(model, bit) => Step::Bit(model, coder.bit(model, bit)),
      Step::Below(bound, value) => Step::Below(bound, coder.below(bound, value)),
      Step::Raw(width, value) => Step::Raw(width, coder.raw(width, value)),
      Step::Wide(value) => Step::Wide(coder.wide(value)),
      Step::Symbol(value) => Step::Symbol(coder.symbol(0, 6, value)),
      Step::Number(value) => Step::Number(coder.number(64, value)),
      Step::Signed(value) => Step::Signed(coder.signed(64, value)),
      Step::Amount(value) => Step::Amount(coder.amount(300, value).unwrap_or(0)),
    }
  }

  // the same steps without their values, as a reader knows them
  fn blank(step: &Step) -> Step {
    match *step {
      Step::Bit(model, _) => Step::Bit(model, false),
      Step::Below(bound, _) => Step::Below(bound, 0),
      Step::Raw(width, _) => Step::Raw(width, 0),
      Step::Wide(_) => Step::Wide(0),
      Step::Symbol(_) => Step::Symbol(0),
      Step::Number(_) => Step::Number(0),
      Step::Signed(_) => Step::Signed(0),
      Step::Amount(_) => Step::Amount(0),
    }
  }

  fn steps() -> impl Strategy<Value = Vec<Step>> {
    let number = prop_oneof![any::<u64>(), 0u64..20, Just(u64::MAX)];
    let signed = prop_oneof![any::<i64>(), -20i64..20, Just(i64::MIN)];
    let round = (-9i128..10, 0u32..38).prop_map(|(digit, zeros)| digit * 10i128.pow(zeros));
    let amount = prop_oneof![any::<i128>(), round, Just(i128::MIN), Just(i128::MAX)];
    let step = prop_oneof![
      (0..MODELS, prop::bool::weighted(0.02)).prop_map(|(model, bit)| Step::Bit(model, bit)),
      (1..=u32::MAX)
        .prop_flat_map(|bound| (Just(bound), 0..bound))
        .prop_map(|(bound, value)| Step::Below(bound, value)),
      (0u32..=64, any::<u64>()).prop_map(|(width, value)| Step::Raw(width, value & mask(width))),
      any::<u128>().prop_map(Step::Wide),
      (0u32..64).prop_map(Step::Symbol),
      number.prop_map(Step::Number),
      signed.prop_map(Step::Signed),
      amount.prop_map(Step::Amount),
    ];
    prop::collection::vec(step, 0..400)
  }

  fn write(odds: &Odds, steps: &[Step]) -> Vec<u8> {
    let mut encoder = Encoder::new(odds);
    for step in steps {
      code(&mut encoder, step);
    }
    encoder.finish()
  }

  proptest! {
    #[test]
    fn reading_gives_back_what_was_written(steps in steps(), odds in prop::collection::vec(any::<u8>(), MODELS)) {
      let odds = Odds(odds);
      let bytes = write(&odds, &steps);
      let mut decoder = Decoder::new(&odds, &bytes);
      let read: Vec<Step> = steps.iter().map(|step| code(&mut decoder, &blank(step))).collect();
      prop_assert_eq!(read, steps);
    }

    #[test]
    fn damaged_bytes_never_panic(steps in steps(), bytes in prop::collection::vec(any::<u8>(), 0..300)) {
      let mut decoder = Decoder::new(&Odds(vec![128; MODELS]), &bytes);
      for step in &steps {
        code(&mut decoder, &blank(step));
      }
    }
  }

  proptest! {
    #[test]
    fn odds_survive_packing(odds in prop::collection::vec(prop_oneof![9 => Just(128u8), 1 => any::<u8>()], 0..500)) {
      let odds = Odds(odds);
      prop_assert_eq!(Odds::unpack(odds.0.len(), &odds.pack()), odds);
    }
  }

  #[test]
  fn long_runs_of_carries_survive() {
    // values at the top of every range keep the bytes before them open
    let steps: Vec<Step> = (0..5000)
      .map(|_| Step::Below(65_536, 65_535))
      .chain([Step::Below(3, 2), Step::Bit(0, true)])
      .collect();
    let odds = Odds(vec![0; MODELS]);
    let bytes = write(&odds, &steps);
    let mut decoder = Decoder::new(&odds, &bytes);
    for step in &steps {
      assert_eq!(&code(&mut decoder, &blank(step)), step);
    }
  }

  #[test]
  fn known_odds_make_a_block_smaller() {
    let steps: Vec<Step> = (0..2000).map(|i| Step::Bit(5, i % 50 == 0)).collect();
    let mut survey = Survey::new(MODELS);
    for step in &steps {
      code(&mut survey, step);
    }
    let informed = write(&survey.odds(), &steps).len();
    // 2000 choices of 1 in 50 hold 283 bits
    assert!((36..45).contains(&informed), "{informed} bytes");
    assert!(write(&Odds(vec![128; MODELS]), &steps).len() > informed);
  }
}
