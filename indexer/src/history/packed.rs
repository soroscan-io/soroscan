/// Numbers in as few bytes as they need, one after the other.
#[derive(Debug, Default)]
pub struct Packer(pub Vec<u8>);

impl Packer {
  pub fn number(&mut self, value: impl Into<u128>) {
    let mut value: u128 = value.into();
    while value >= 128 {
      let [low, ..] = value.to_le_bytes();
      self.0.push(low | 128);
      value >>= 7;
    }
    let [last, ..] = value.to_le_bytes();
    self.0.push(last);
  }

  /// Small numbers of either sign stay short.
  pub fn signed(&mut self, value: i128) {
    let folded = (value << 1) ^ (value >> 127);
    self.number(u128::from_le_bytes(folded.to_le_bytes()));
  }

  /// The number of bytes, then the bytes.
  pub fn bytes(&mut self, bytes: &[u8]) {
    self.number(u64::try_from(bytes.len()).unwrap_or(u64::MAX));
    self.0.extend(bytes);
  }
}

/// Reads what a `Packer` wrote; None at the first thing that does not fit.
#[derive(Debug)]
pub struct Unpacker<'a>(pub &'a [u8]);

impl<'a> Unpacker<'a> {
  pub fn number<T: TryFrom<u128>>(&mut self) -> Option<T> {
    let mut value = 0u128;
    for shift in (0..128).step_by(7) {
      let (byte, rest) = self.0.split_first()?;
      self.0 = rest;
      value |= u128::from(byte & 127) << shift;
      if *byte < 128 {
        return T::try_from(value).ok();
      }
    }
    None
  }

  pub fn signed(&mut self) -> Option<i128> {
    let folded: u128 = self.number()?;
    let half = i128::from_le_bytes((folded >> 1).to_le_bytes());
    Some(if folded & 1 == 1 { !half } else { half })
  }

  pub fn bytes(&mut self) -> Option<&'a [u8]> {
    let length = self.number()?;
    let (bytes, rest) = self.0.split_at_checked(length)?;
    self.0 = rest;
    Some(bytes)
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use proptest::prelude::*;

  proptest! {
    #[test]
    fn reading_gives_back_what_was_written(
      number in prop_oneof![any::<u128>(), 0u128..300],
      signed in prop_oneof![any::<i128>(), -300i128..300, Just(i128::MIN)],
      bytes in prop::collection::vec(any::<u8>(), 0..300),
    ) {
      let mut packer = Packer::default();
      packer.number(number);
      packer.signed(signed);
      packer.bytes(&bytes);
      let mut unpacker = Unpacker(&packer.0);
      prop_assert_eq!(unpacker.number(), Some(number));
      prop_assert_eq!(unpacker.signed(), Some(signed));
      prop_assert_eq!(unpacker.bytes(), Some(&bytes[..]));
      prop_assert_eq!(unpacker.number::<u8>(), None);
    }

    #[test]
    fn damaged_bytes_never_panic(bytes in prop::collection::vec(any::<u8>(), 0..60)) {
      let mut unpacker = Unpacker(&bytes);
      while unpacker.number::<u32>().is_some() && unpacker.bytes().is_some() {}
    }
  }
}
