/// The networks that ledgers are read from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Network {
  Mainnet,
  Testnet,
}

impl Network {
  /// What everybody signs along with a transaction, so that it counts on this
  /// network only: the hash of "Public Global Stellar Network ; September 2015"
  /// or of "Test SDF Network ; September 2015".
  pub const fn id(self) -> [u8; 32] {
    match self {
      Self::Mainnet => [
        0x7a, 0xc3, 0x39, 0x97, 0x54, 0x4e, 0x31, 0x75, 0xd2, 0x66, 0xbd, 0x02, 0x24, 0x39, 0xb2,
        0x2c, 0xdb, 0x16, 0x50, 0x8c, 0x01, 0x16, 0x3f, 0x26, 0xe5, 0xcb, 0x2a, 0x3e, 0x10, 0x45,
        0xa9, 0x79,
      ],
      Self::Testnet => [
        0xce, 0xe0, 0x30, 0x2d, 0x59, 0x84, 0x4d, 0x32, 0xbd, 0xca, 0x91, 0x5c, 0x82, 0x03, 0xdd,
        0x44, 0xb3, 0x3f, 0xbb, 0x7e, 0xdc, 0x19, 0x05, 0x1e, 0xa3, 0x7a, 0xbe, 0xdf, 0x28, 0xec,
        0xd4, 0x72,
      ],
    }
  }
}

#[cfg(test)]
mod tests {
  use sha2::{Digest, Sha256};

  use super::*;

  #[test]
  fn an_id_is_the_hash_of_the_name() {
    for (network, name) in [
      (
        Network::Mainnet,
        "Public Global Stellar Network ; September 2015",
      ),
      (Network::Testnet, "Test SDF Network ; September 2015"),
    ] {
      assert_eq!(network.id().as_slice(), Sha256::digest(name).as_slice());
    }
  }
}
