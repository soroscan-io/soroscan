/// Adds a number in as few bytes as it needs, seven bits in each.
pub fn put(out: &mut Vec<u8>, mut number: u128) {
  loop {
    let low = u8::try_from(number & 127).unwrap_or(0);
    number >>= 7;
    if number == 0 {
      out.push(low);
      break;
    }
    out.push(low | 128);
  }
}

/// Reads such numbers. None when the bytes end too soon, or when a number is
/// larger than it may be.
pub struct Numbers<'a>(pub &'a [u8]);

impl Numbers<'_> {
  pub fn wide(&mut self) -> Option<u128> {
    let (mut number, mut shift) = (0u128, 0u32);
    loop {
      let (byte, rest) = self.0.split_first()?;
      self.0 = rest;
      let bits = u128::from(byte & 127);
      let shifted = bits.checked_shl(shift)?;
      if shifted >> shift != bits {
        return None;
      }
      number |= shifted;
      if *byte < 128 {
        return Some(number);
      }
      shift = shift.checked_add(7)?;
    }
  }

  pub fn small(&mut self) -> Option<u32> {
    // most numbers are a single byte
    if let Some((byte, rest)) = self.0.split_first()
      && *byte < 128
    {
      self.0 = rest;
      return Some(u32::from(*byte));
    }
    u32::try_from(self.wide()?).ok()
  }

  pub fn split(&mut self, length: usize) -> Option<Self> {
    let (column, rest) = self.0.split_at_checked(length)?;
    self.0 = rest;
    Some(Numbers(column))
  }
}

/// The sign goes to the lowest bit, so that small amounts stay short.
pub fn folded(amount: i128) -> u128 {
  ((amount << 1) ^ (amount >> 127)).cast_unsigned()
}

pub fn unfolded(number: u128) -> i128 {
  let half = (number >> 1).cast_signed();
  if number & 1 == 1 { !half } else { half }
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  #[test]
  fn a_number_beyond_its_room_is_refused() {
    assert_eq!(Numbers(&[255; 40]).wide(), None);
    let mut largest = Vec::new();
    put(&mut largest, u128::MAX);
    assert_eq!(largest.len(), 19);
    *largest.last_mut().unwrap() += 4;
    assert_eq!(Numbers(&largest).wide(), None);
    let mut large = Vec::new();
    put(&mut large, 1 << 32);
    assert_eq!(Numbers(&large).small(), None);
  }

  proptest! {
    #[test]
    fn numbers_come_back(amounts: Vec<i128>, small: Vec<u32>) {
      let mut bytes = Vec::new();
      amounts.iter().for_each(|amount| put(&mut bytes, folded(*amount)));
      small.iter().for_each(|number| put(&mut bytes, (*number).into()));
      let mut numbers = Numbers(&bytes);
      for amount in amounts {
        prop_assert_eq!(numbers.wide().map(unfolded), Some(amount));
      }
      for number in small {
        prop_assert_eq!(numbers.small(), Some(number));
      }
      prop_assert!(numbers.0.is_empty());
    }
  }
}
