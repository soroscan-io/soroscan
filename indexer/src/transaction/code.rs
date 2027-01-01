//! What the code of a contract says about itself.

use std::collections::BTreeSet;

use stellar_xdr::{Limited, Limits, ReadXdr, ScSpecEntry};

const HEADER: [u8; 8] = *b"\0asm\x01\0\0\0";
const CUSTOM: u8 = 0;
const IMPORTS: u8 = 2;
const EXPORTS: u8 = 7;
const FUNCTION: u8 = 0;
const SPEC: &[u8] = b"contractspecv0";
const SPEC_DEPTH: u32 = 100;

/// A way to check a signature that the network offers to contracts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Check {
  Ed25519,
  Secp256k1,
  Secp256r1,
  MlDsa44,
  MlDsa65,
  MlDsa87,
}

impl Check {
  pub const ALL: [Self; 6] = [
    Self::Ed25519,
    Self::Secp256k1,
    Self::Secp256r1,
    Self::MlDsa44,
    Self::MlDsa65,
    Self::MlDsa87,
  ];

  pub fn name(self) -> &'static str {
    match self {
      Self::Ed25519 => "ed25519",
      Self::Secp256k1 => "secp256k1",
      Self::Secp256r1 => "secp256r1",
      Self::MlDsa44 => "ml_dsa_44",
      Self::MlDsa65 => "ml_dsa_65",
      Self::MlDsa87 => "ml_dsa_87",
    }
  }

  pub fn named(name: &str) -> Option<Self> {
    Self::ALL.into_iter().find(|check| check.name() == name)
  }

  pub fn is_post_quantum(self) -> bool {
    match self {
      Self::MlDsa44 | Self::MlDsa65 | Self::MlDsa87 => true,
      Self::Ed25519 | Self::Secp256k1 | Self::Secp256r1 => false,
    }
  }

  // by the names that the network gives to its functions
  fn imported(module: &[u8], name: &[u8]) -> Option<Self> {
    if module != b"c" {
      return None;
    }
    match name {
      b"0" => Some(Self::Ed25519),
      b"2" => Some(Self::Secp256k1),
      b"3" => Some(Self::Secp256r1),
      b"A" => Some(Self::MlDsa44),
      b"B" => Some(Self::MlDsa65),
      b"C" => Some(Self::MlDsa87),
      _ => None,
    }
  }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ErrorName {
  pub number: u32,
  pub name: String,
  pub description: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Code {
  pub checks: Vec<Check>,
  pub errors: Vec<ErrorName>,
}

impl Code {
  /// None when it is no program or one that nobody can read.
  pub fn read(wasm: &[u8]) -> Option<Self> {
    let mut rest = Bytes(wasm.strip_prefix(&HEADER)?);
    let mut code = Self::default();
    while !rest.0.is_empty() {
      let id = rest.byte()?;
      let mut section = Bytes(rest.sized()?);
      match id {
        IMPORTS => code.checks = checks(&mut section)?,
        CUSTOM if section.sized() == Some(SPEC) => code.errors.extend(errors(section.0)),
        _ => {}
      }
    }
    Some(code)
  }

  pub fn error(&self, number: u32) -> Option<&ErrorName> {
    self.errors.iter().find(|error| error.number == number)
  }
}

/// The names of what others can call. None when it is no program.
pub fn functions(wasm: &[u8]) -> Option<BTreeSet<&[u8]>> {
  let mut rest = Bytes(wasm.strip_prefix(&HEADER)?);
  let mut functions = BTreeSet::new();
  while !rest.0.is_empty() {
    let id = rest.byte()?;
    let mut section = Bytes(rest.sized()?);
    if id != EXPORTS {
      continue;
    }
    for _ in 0..section.number()? {
      let name = section.sized()?;
      let kind = section.byte()?;
      section.number()?;
      if kind == FUNCTION {
        functions.insert(name);
      }
    }
  }
  Some(functions)
}

struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
  fn byte(&mut self) -> Option<u8> {
    let (first, rest) = self.0.split_first()?;
    self.0 = rest;
    Some(*first)
  }

  // seven bits in each byte, the lowest first
  fn number(&mut self) -> Option<u32> {
    let mut number = 0u64;
    for shift in [0u32, 7, 14, 21, 28] {
      let byte = self.byte()?;
      number |= u64::from(byte & 0x7f).checked_shl(shift)?;
      if byte & 0x80 == 0 {
        return number.try_into().ok();
      }
    }
    None
  }

  fn sized(&mut self) -> Option<&'a [u8]> {
    let length = usize::try_from(self.number()?).ok()?;
    let (sized, rest) = self.0.split_at_checked(length)?;
    self.0 = rest;
    Some(sized)
  }
}

fn checks(section: &mut Bytes<'_>) -> Option<Vec<Check>> {
  let mut checks = Vec::new();
  for _ in 0..section.number()? {
    let (module, name) = (section.sized()?, section.sized()?);
    // a contract can import nothing but functions
    if section.byte()? != 0 {
      return None;
    }
    section.number()?;
    checks.extend(Check::imported(module, name));
  }
  Some(checks)
}

// ends at the first entry that cannot be read
fn errors(spec: &[u8]) -> Vec<ErrorName> {
  let limits = Limits {
    depth: SPEC_DEPTH,
    len: spec.len(),
  };
  let mut errors = Vec::new();
  for entry in ScSpecEntry::read_xdr_iter(&mut Limited::new(spec, limits)).map_while(Result::ok) {
    if let ScSpecEntry::UdtErrorEnumV0(error) = entry {
      errors.extend(error.cases.iter().map(|case| ErrorName {
        number: case.value,
        name: case.name.to_utf8_string_lossy(),
        description: case.doc.to_utf8_string_lossy(),
      }));
    }
  }
  errors
}

#[cfg(test)]
#[allow(clippy::arithmetic_side_effects)]
mod tests {
  use super::*;
  use proptest::prelude::*;
  use stellar_xdr::{ScSpecUdtErrorEnumCaseV0, ScSpecUdtErrorEnumV0, WriteXdr};

  fn sized(bytes: &[u8]) -> Vec<u8> {
    let length = u8::try_from(bytes.len()).unwrap();
    assert!(length < 128);
    [&[length], bytes].concat()
  }

  fn section(id: u8, content: &[u8]) -> Vec<u8> {
    [&[id], sized(content).as_slice()].concat()
  }

  fn import(module: &[u8], name: &[u8]) -> Vec<u8> {
    [sized(module), sized(name), vec![0, 3]].concat()
  }

  fn program() -> Vec<u8> {
    let imports = [
      vec![3],
      import(b"c", b"B"),
      import(b"l", b"B"),
      import(b"c", b"_"),
    ];
    let case = ScSpecUdtErrorEnumCaseV0 {
      doc: "Nothing is left".try_into().unwrap(),
      name: "Empty".try_into().unwrap(),
      value: 4,
    };
    let entry = ScSpecEntry::UdtErrorEnumV0(ScSpecUdtErrorEnumV0 {
      cases: vec![case].try_into().unwrap(),
      ..ScSpecUdtErrorEnumV0::default()
    });
    let spec = entry.to_xdr(Limits::none()).unwrap();
    [
      HEADER.to_vec(),
      section(1, &[0]),
      section(IMPORTS, &imports.concat()),
      section(CUSTOM, &[sized(b"other"), vec![1, 2]].concat()),
      section(CUSTOM, &[sized(SPEC), spec].concat()),
    ]
    .concat()
  }

  #[test]
  fn tells_its_checks_and_errors() {
    let code = Code::read(&program()).unwrap();
    assert_eq!(code.checks, [Check::MlDsa65]);
    let error = code.error(4).unwrap();
    assert_eq!(
      (error.name.as_str(), error.description.as_str()),
      ("Empty", "Nothing is left")
    );
    assert_eq!(code.error(5), None);
  }

  #[test]
  fn tells_which_functions_can_be_called() {
    let exports = [
      vec![3],
      [sized(b"balance"), vec![0, 1]].concat(),
      [sized(b"memory"), vec![2, 0]].concat(),
      [sized(b"total_supply"), vec![0, 2]].concat(),
    ];
    let program = [program(), section(EXPORTS, &exports.concat())].concat();
    let found = functions(&program).unwrap();
    let names: Vec<&[u8]> = found.into_iter().collect();
    assert_eq!(names, [b"balance".as_slice(), b"total_supply"]);
    assert_eq!(functions(&program[..program.len() - 1]), None);
    assert_eq!(functions(b"text"), None);
  }

  #[test]
  fn damaged_code_says_nothing() {
    let program = program();
    assert_eq!(Code::read(b"text"), None);
    assert_eq!(Code::read(&program[..program.len() - 1]), None);
  }

  proptest! {
    #[test]
    fn any_bytes_can_be_read(start in any::<prop::sample::Index>(), noise in prop::collection::vec(any::<u8>(), 0..60)) {
      let program = program();
      let _ = Code::read(&[&HEADER, noise.as_slice()].concat());
      let at = start.index(program.len());
      let _ = Code::read(&[&program[..at], noise.as_slice()].concat());
    }
  }
}
