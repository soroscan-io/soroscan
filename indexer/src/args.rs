use std::fmt::Write;

use stellar_xdr::{Limits, ScError, ScVal, WriteXdr};

use crate::error::Result;

const LARGEST_JSON_INTEGER: u64 = i64::MAX.unsigned_abs();

/// Call arguments as a JSON array. Integers above 64 signed bits are strings,
/// because readers would lose digits.
pub fn to_json(data: &ScVal) -> Result<String> {
  let mut out = String::new();
  if let ScVal::Vec(Some(values)) = data {
    write_values(&mut out, values)?;
    return Ok(out);
  }
  out.push('['); // a single argument arrives without its list
  write_value(&mut out, data)?;
  out.push(']');
  Ok(out)
}

/// One value in the form that arguments have.
pub fn value_to_json(value: &ScVal) -> Result<String> {
  let mut out = String::new();
  write_value(&mut out, value)?;
  Ok(out)
}

/// Values as a JSON array.
pub fn values_to_json(values: &[ScVal]) -> Result<String> {
  let mut out = String::new();
  write_values(&mut out, values)?;
  Ok(out)
}

fn write_values(out: &mut String, values: &[ScVal]) -> Result<()> {
  out.push('[');
  for (position, value) in values.iter().enumerate() {
    if position > 0 {
      out.push(',');
    }
    write_value(out, value)?;
  }
  out.push(']');
  Ok(())
}

fn write_value(out: &mut String, value: &ScVal) -> Result<()> {
  match value {
    ScVal::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
    ScVal::Void => out.push_str("null"),
    ScVal::U32(value) => out.push_str(&value.to_string()),
    ScVal::I32(value) => out.push_str(&value.to_string()),
    ScVal::U64(value) => write_unsigned(out, *value),
    ScVal::I64(value) => out.push_str(&value.to_string()),
    ScVal::Timepoint(value) => write_unsigned(out, value.0),
    ScVal::Duration(value) => write_unsigned(out, value.0),
    ScVal::U128(value) => write_string(out, value.to_string().as_bytes()),
    ScVal::I128(value) => write_string(out, value.to_string().as_bytes()),
    ScVal::U256(value) => write_string(out, value.to_string().as_bytes()),
    ScVal::I256(value) => write_string(out, value.to_string().as_bytes()),
    ScVal::Bytes(value) => write_string(out, hex(value.0.as_slice()).as_bytes()),
    ScVal::String(value) => write_string(out, value.0.as_slice()),
    ScVal::Symbol(value) => write_string(out, value.0.as_slice()),
    ScVal::Address(value) => write_string(out, value.to_string().as_bytes()),
    ScVal::Vec(None) => out.push_str("[]"),
    ScVal::Vec(Some(values)) => write_values(out, values)?,
    ScVal::Map(None) => out.push_str("{}"),
    ScVal::Map(Some(entries)) => {
      out.push('{');
      for (position, entry) in entries.iter().enumerate() {
        if position > 0 {
          out.push(',');
        }
        let mut key = String::new();
        write_value(&mut key, &entry.key)?;
        if key.starts_with('"') {
          out.push_str(&key);
        } else {
          write_string(out, key.as_bytes()); // JSON allows only text as a key
        }
        out.push(':');
        write_value(out, &entry.val)?;
      }
      out.push('}');
    }
    ScVal::Error(ScError::Contract(code)) => {
      write_string(out, format!("ScErrorTypeSceContract({code})").as_bytes());
    }
    ScVal::Error(
      error @ (ScError::WasmVm(code)
      | ScError::Context(code)
      | ScError::Storage(code)
      | ScError::Object(code)
      | ScError::Crypto(code)
      | ScError::Events(code)
      | ScError::Budget(code)
      | ScError::Value(code)
      | ScError::Auth(code)),
    ) => {
      let text = format!(
        "ScErrorTypeSce{}(ScErrorCodeScec{})",
        error.name(),
        code.name()
      );
      write_string(out, text.as_bytes());
    }
    // the network cannot pass these as arguments; the exact bytes are kept
    ScVal::ContractInstance(_)
    | ScVal::LedgerKeyContractInstance
    | ScVal::LedgerKeyNonce(_)
    | ScVal::ExecutableTag(_) => {
      let raw = value.to_xdr(Limits::none())?;
      write_string(out, format!("xdr:{}", hex(&raw)).as_bytes());
    }
  }
  Ok(())
}

fn write_unsigned(out: &mut String, value: u64) {
  let text = value.to_string();
  if value > LARGEST_JSON_INTEGER {
    write_string(out, text.as_bytes());
  } else {
    out.push_str(&text);
  }
}

pub fn hex(bytes: &[u8]) -> String {
  bytes.iter().fold(String::new(), |mut out, byte| {
    let _ = write!(out, "{byte:02x}"); // writing to a String cannot fail
    out
  })
}

// markup characters are escaped so the text stays safe inside a page
fn write_string(out: &mut String, bytes: &[u8]) {
  out.push('"');
  for chunk in bytes.utf8_chunks() {
    for character in chunk.valid().chars() {
      match character {
        '\0' => out.push_str("\\ufffd"), // jsonb cannot store NUL, so this differs from the network's bytes
        '"' => out.push_str("\\\""),
        '\\' => out.push_str("\\\\"),
        '\n' => out.push_str("\\n"),
        '\r' => out.push_str("\\r"),
        '\t' => out.push_str("\\t"),
        '\u{8}' => out.push_str("\\b"),
        '\u{c}' => out.push_str("\\f"),
        '<' | '>' | '&' | '\u{2028}' | '\u{2029}' | '\u{1}'..='\u{1f}' => {
          let _ = write!(out, "\\u{:04x}", u32::from(character)); // writing to a String cannot fail
        }
        _ => out.push(character),
      }
    }
    for _ in chunk.invalid() {
      out.push_str("\\ufffd");
    }
  }
  out.push('"');
}

#[cfg(test)]
mod tests {
  use super::*;
  use stellar_xdr::{
    Int128Parts, ScBytes, ScErrorCode, ScMap, ScMapEntry, ScString, ScVec, UInt128Parts,
  };

  fn text(bytes: &[u8]) -> ScVal {
    ScVal::String(ScString(bytes.to_vec().try_into().unwrap()))
  }

  #[test]
  fn keeps_every_digit_of_wide_integers() {
    let values = vec![
      ScVal::U64(u64::MAX),
      ScVal::U64(LARGEST_JSON_INTEGER),
      ScVal::I128(Int128Parts {
        hi: -1,
        lo: u64::MAX,
      }),
    ];
    let data = ScVal::Vec(Some(ScVec(values.try_into().unwrap())));
    assert_eq!(
      to_json(&data).unwrap(),
      r#"["18446744073709551615",9223372036854775807,"-1"]"#
    );
  }

  #[test]
  fn names_errors_as_older_rows_do() {
    for (error, wanted) in [
      (ScError::Contract(7), "ScErrorTypeSceContract(7)"),
      (
        ScError::WasmVm(ScErrorCode::InternalError),
        "ScErrorTypeSceWasmVm(ScErrorCodeScecInternalError)",
      ),
      (
        ScError::Auth(ScErrorCode::ArithDomain),
        "ScErrorTypeSceAuth(ScErrorCodeScecArithDomain)",
      ),
    ] {
      let text = to_json(&ScVal::Error(error)).unwrap();
      assert_eq!(text, format!("[\"{wanted}\"]"));
    }
  }

  #[test]
  fn escapes_hostile_text() {
    assert_eq!(
      to_json(&text(b"<b>\"\\\n\x01\xff")).unwrap(),
      r#"["\u003cb\u003e\"\\\n\u0001\ufffd"]"#
    );
  }

  #[test]
  fn replaces_nul_which_the_database_cannot_store() {
    assert_eq!(to_json(&text(b"a\0b")).unwrap(), r#"["a\ufffdb"]"#);
  }

  fn list(values: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(ScVec(values.try_into().unwrap())))
  }

  fn address(text: &str) -> ScVal {
    ScVal::Address(text.parse().unwrap())
  }

  #[test]
  fn writes_each_kind_of_value() {
    const ACCOUNT: &str = "GC6ZEX4LRNXAZZ75X3II7HTMOTCE2LOXXQLG7CULAWN6RI3NTMBPINN2";
    // the example of SEP-23, whose id uses the highest bit
    const MUXED: &str = "WA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAACWJY";
    let small = UInt128Parts { hi: 0, lo: 42 };
    let negative = Int128Parts { hi: -1, lo: 5 };
    let bytes = ScBytes(vec![0xde, 0xad].try_into().unwrap());
    for (value, wanted) in [
      (
        list(vec![ScVal::U32(1), text(b"b")]),
        r#"[1,"b"]"#.to_owned(),
      ),
      (list(vec![]), "[]".to_owned()),
      (ScVal::Void, "[null]".to_owned()),
      (
        list(vec![ScVal::Bool(true), ScVal::Bool(false)]),
        "[true,false]".to_owned(),
      ),
      (ScVal::U128(small), r#"["42"]"#.to_owned()),
      (
        ScVal::I128(negative),
        r#"["-18446744073709551611"]"#.to_owned(),
      ),
      (ScVal::Bytes(bytes), r#"["dead"]"#.to_owned()),
      (address(ACCOUNT), format!(r#"["{ACCOUNT}"]"#)),
      (address(MUXED), format!(r#"["{MUXED}"]"#)),
      (list(vec![list(vec![ScVal::I32(-1)])]), "[[-1]]".to_owned()),
    ] {
      assert_eq!(to_json(&value).unwrap(), wanted);
    }
  }

  #[test]
  fn quotes_keys_that_are_not_text() {
    let entry = ScMapEntry {
      key: ScVal::U32(7),
      val: ScVal::Void,
    };
    let data = ScVal::Map(Some(ScMap(vec![entry].try_into().unwrap())));
    assert_eq!(to_json(&data).unwrap(), r#"[{"7":null}]"#);
  }
}
