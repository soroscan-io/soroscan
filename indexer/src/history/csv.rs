/// Appends a field the way PostgreSQL writes it in CSV, so that both can be
/// compared byte by byte.
pub fn field(out: &mut Vec<u8>, value: &[u8]) {
  let special = |byte: &u8| matches!(byte, b',' | b'"' | b'\r' | b'\n');
  if !value.is_empty() && !value.iter().any(special) {
    out.extend(value);
    return;
  }
  out.push(b'"');
  for byte in value {
    if *byte == b'"' {
      out.push(b'"');
    }
    out.push(*byte);
  }
  out.push(b'"');
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_what_needs_quotes_gets_them() {
    for (value, wanted) in [
      (b"swap".as_slice(), b"swap".as_slice()),
      (b"", b"\"\""),
      (b"a,b", b"\"a,b\""),
      (b"say \"x\"", b"\"say \"\"x\"\"\""),
      (b"two\nlines", b"\"two\nlines\""),
      (b"\r", b"\"\r\""),
      (b" a\tb\\.", b" a\tb\\."),
      (b"\0\xff'", b"\0\xff'"),
    ] {
      let mut out = Vec::new();
      field(&mut out, value);
      assert_eq!(out, wanted);
    }
  }
}
