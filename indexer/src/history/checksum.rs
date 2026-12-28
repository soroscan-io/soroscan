use std::sync::LazyLock;

// one step of the usual CRC-32 for every byte value
static TABLE: LazyLock<[u32; 256]> = LazyLock::new(|| {
  std::array::from_fn(|byte| {
    let mut value = u32::try_from(byte).unwrap_or(0);
    for _ in 0..8 {
      let odd = value & 1 == 1;
      value >>= 1;
      if odd {
        value ^= 0xedb8_8320;
      }
    }
    value
  })
});

/// CRC-32 as zip and PNG use it. It finds damage, not forgery.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Checksum(pub u32);

impl Checksum {
  /// The checksum of everything so far and these bytes.
  pub fn with(self, bytes: &[u8]) -> Self {
    let table: &[u32; 256] = &TABLE;
    let mut state = !self.0;
    for byte in bytes {
      let [low, ..] = state.to_le_bytes();
      let step = table.get(usize::from(low ^ byte)).copied().unwrap_or(0);
      state = (state >> 8) ^ step;
    }
    Self(!state)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn matches_the_published_check_value() {
    let sum = Checksum::default().with(b"12345").with(b"6789");
    assert_eq!(sum, Checksum(0xcbf4_3926));
  }
}
