//! Strict readings of what a contract answers. It can answer anything.

use stellar_strkey::Contract;
use stellar_xdr::{ScAddress, ScSymbol, ScVal, ScVec};

use super::model::Amount;

pub type Reading<T> = Result<T, String>;

const LONGEST_NAME: usize = 100;

fn unexpected<T>(what: &str, value: &ScVal) -> Reading<T> {
  Err(format!("{what} is a {}", value.name()))
}

pub fn amount(value: &ScVal) -> Reading<Amount> {
  let given = if let ScVal::I128(parts) = value {
    Some(i128::from(parts))
  } else if let ScVal::U128(parts) = value {
    i128::try_from(u128::from(parts)).ok()
  } else {
    return unexpected("an amount", value);
  };
  let given = given.and_then(Amount::new);
  given.ok_or_else(|| "an amount is out of range".to_owned())
}

pub fn contract(value: &ScVal) -> Reading<String> {
  if let ScVal::Address(ScAddress::Contract(id)) = value {
    return Ok(format!("{}", Contract(id.0.0)));
  }
  unexpected("the address of a contract", value)
}

pub fn number(value: &ScVal) -> Reading<u32> {
  if let ScVal::U32(number) = value {
    return Ok(*number);
  }
  unexpected("a number", value)
}

pub fn flag(value: &ScVal) -> Reading<bool> {
  if let ScVal::Bool(flag) = value {
    return Ok(*flag);
  }
  unexpected("a yes or no", value)
}

/// How many there are, in any of the usual widths.
pub fn count(value: &ScVal) -> Reading<u32> {
  let given = if let ScVal::U32(count) = value {
    Some(*count)
  } else if let ScVal::U64(count) = value {
    u32::try_from(*count).ok()
  } else {
    u32::try_from(amount(value)?.get()).ok()
  };
  given.ok_or_else(|| "a count is out of range".to_owned())
}

/// Seconds since 1970.
pub fn time(value: &ScVal) -> Reading<u64> {
  if let ScVal::U64(second) = value {
    return Ok(*second);
  }
  unexpected("a time", value)
}

pub fn bytes(value: &ScVal) -> Reading<&[u8]> {
  if let ScVal::Bytes(bytes) = value {
    return Ok(bytes.0.as_slice());
  }
  unexpected("a row of bytes", value)
}

/// A short text of one line.
pub fn name(value: &ScVal) -> Reading<String> {
  let ScVal::String(name) = value else {
    return unexpected("a name", value);
  };
  let name = name.0.to_utf8_string_lossy();
  let shown = name.chars().filter(|letter| !letter.is_control());
  Ok(shown.take(LONGEST_NAME).collect())
}

/// The values of a list with at most `most` of them.
pub fn list(value: &ScVal, most: usize) -> Reading<&[ScVal]> {
  let ScVal::Vec(Some(values)) = value else {
    return unexpected("a list", value);
  };
  if values.len() > most {
    return Err(format!("a list has {} values", values.len()));
  }
  Ok(values.as_slice())
}

/// The keys and values of a map with at most `most` of them.
pub fn pairs(value: &ScVal, most: usize) -> Reading<impl Iterator<Item = (&ScVal, &ScVal)>> {
  let ScVal::Map(Some(entries)) = value else {
    return unexpected("a map", value);
  };
  if entries.len() > most {
    return Err(format!("a map has {} entries", entries.len()));
  }
  Ok(entries.iter().map(|entry| (&entry.key, &entry.val)))
}

pub fn field<'a>(value: &'a ScVal, name: &str) -> Reading<&'a ScVal> {
  let ScVal::Map(Some(fields)) = value else {
    return unexpected("a record", value);
  };
  let is_named =
    |key: &ScVal| matches!(key, ScVal::Symbol(key) if key.0.as_slice() == name.as_bytes());
  let entry = fields.iter().find(|entry| is_named(&entry.key));
  let entry = entry.ok_or_else(|| format!("a record has no {name}"))?;
  Ok(&entry.val)
}

/// What a contract keeps under a name of its own, as the usual tools write it.
pub fn stored<'a>(instance: &'a ScVal, name: &str) -> Reading<&'a ScVal> {
  let ScVal::ContractInstance(instance) = instance else {
    return unexpected("an instance", instance);
  };
  let key = variant(name)?;
  let entry = instance.storage.iter().flat_map(|storage| storage.iter());
  let entry = entry.into_iter().find(|entry| entry.key == key);
  let entry = entry.ok_or_else(|| format!("it keeps no {name}"))?;
  Ok(&entry.val)
}

/// What a contract calls itself in its own entry, if it does.
pub fn own_name(instance: &ScVal) -> Option<String> {
  let ScVal::ContractInstance(instance) = instance else {
    return None;
  };
  let find = |wanted: &str| {
    let mut entries = instance.storage.iter().flat_map(|storage| storage.iter());
    let is_wanted =
      |key: &ScVal| matches!(key, ScVal::Symbol(key) if key.0.as_slice() == wanted.as_bytes());
    entries
      .find(|entry| is_wanted(&entry.key))
      .map(|entry| &entry.val)
  };
  let of_token = || field(find("METADATA")?, "name").ok();
  let name = name(find("Name").or_else(of_token)?).ok()?;
  Some(name).filter(|name| !name.trim().is_empty())
}

/// The key that the usual tools make of a name.
pub fn variant(name: &str) -> Reading<ScVal> {
  variant_of(name, Vec::new())
}

/// The same with values behind the name.
pub fn variant_of(name: &str, values: Vec<ScVal>) -> Reading<ScVal> {
  let failed = |_| format!("{name} is no key");
  let mut key = vec![ScVal::Symbol(ScSymbol(
    name.try_into().map_err(|_| format!("{name} is no key"))?,
  ))];
  key.extend(values);
  Ok(ScVal::Vec(Some(ScVec(key.try_into().map_err(failed)?))))
}

#[cfg(test)]
pub mod made {
  use super::*;
  use stellar_xdr::{
    ContractExecutable, ContractId, Hash, Int128Parts, ScContractInstance, ScMap, ScMapEntry,
    ScString,
  };

  pub fn int(amount: i128) -> ScVal {
    ScVal::I128(Int128Parts {
      hi: i64::try_from(amount >> 64).unwrap(),
      lo: u64::try_from(amount & i128::from(u64::MAX)).unwrap(),
    })
  }

  pub fn text(text: &str) -> ScVal {
    ScVal::String(ScString(text.try_into().unwrap()))
  }

  pub fn address(id: u8) -> ScVal {
    ScVal::Address(ScAddress::Contract(ContractId(Hash([id; 32]))))
  }

  pub fn list(values: &[ScVal]) -> ScVal {
    ScVal::Vec(Some(ScVec(values.to_vec().try_into().unwrap())))
  }

  pub fn instance(entries: &[(ScVal, ScVal)]) -> ScVal {
    let entries = entries.iter().map(|(key, value)| ScMapEntry {
      key: key.clone(),
      val: value.clone(),
    });
    ScVal::ContractInstance(ScContractInstance {
      executable: ContractExecutable::Wasm(Hash([9; 32])),
      storage: Some(ScMap(entries.collect::<Vec<_>>().try_into().unwrap())),
    })
  }

  pub fn record(fields: &[(&str, ScVal)]) -> ScVal {
    let fields = fields.iter().map(|(name, value)| ScMapEntry {
      key: ScVal::Symbol((*name).try_into().unwrap()),
      val: value.clone(),
    });
    ScVal::Map(Some(ScMap(fields.collect::<Vec<_>>().try_into().unwrap())))
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use stellar_xdr::UInt128Parts;

  #[test]
  fn an_amount_has_128_bits_and_a_sign_that_must_not_be_used() {
    let unsigned = |hi| ScVal::U128(UInt128Parts { hi, lo: 1 });
    assert_eq!(amount(&made::int(5)).unwrap().get(), 5);
    assert_eq!(amount(&unsigned(1)).unwrap().get(), (1 << 64) + 1);
    for wrong in [
      made::int(-1),
      unsigned(1 << 63),
      ScVal::U64(5),
      ScVal::Void,
      made::text("5"),
    ] {
      assert!(amount(&wrong).is_err(), "{wrong:?}");
    }
  }

  #[test]
  fn another_shape_is_an_error() {
    let account = "GC6ZEX4LRNXAZZ75X3II7HTMOTCE2LOXXQLG7CULAWN6RI3NTMBPINN2";
    assert!(contract(&ScVal::Address(account.parse().unwrap())).is_err());
    assert!(contract(&made::text("C")).is_err());
    assert!(number(&made::int(1)).is_err());
    assert!(flag(&ScVal::Void).is_err());
    assert!(list(&ScVal::Vec(None), 5).is_err());
    let three = made::list(&[ScVal::Void, ScVal::Void, ScVal::Void]);
    assert_eq!(list(&three, 3).unwrap().len(), 3);
    assert!(list(&three, 2).is_err());
    let record = made::record(&[("long", ScVal::U32(1))]);
    assert_eq!(field(&record, "long"), Ok(&ScVal::U32(1)));
    assert!(field(&record, "short").is_err());
    assert!(field(&three, "long").is_err());
  }

  #[test]
  fn a_contract_keeps_values_under_names_of_its_own() {
    let entry = |key, value| (key, ScVal::U32(value));
    let instance = made::instance(&[
      entry(variant("Reserve").unwrap(), 1),
      entry(ScVal::Symbol("Rate".try_into().unwrap()), 2),
    ]);
    assert_eq!(stored(&instance, "Reserve"), Ok(&ScVal::U32(1)));
    assert!(stored(&instance, "Rate").is_err());
    assert!(stored(&made::text("Reserve"), "Reserve").is_err());
    let key = variant_of("Balance", vec![made::address(1)]).unwrap();
    assert_eq!(list(&key, 2).unwrap().get(1), Some(&made::address(1)));
    assert!(variant(&"a".repeat(33)).is_err());
  }

  #[test]
  fn a_contract_may_call_itself_something() {
    let key = |key: &str| ScVal::Symbol(key.try_into().unwrap());
    let token = |name| (key("METADATA"), made::record(&[("name", made::text(name))]));
    let own = |entries: &[(ScVal, ScVal)]| own_name(&made::instance(entries));
    assert_eq!(own(&[token("A share")]), Some("A share".to_owned()));
    let both = [token("A share"), (key("Name"), made::text("A pool"))];
    assert_eq!(own(&both), Some("A pool".to_owned()));
    assert_eq!(own(&[token(" ")]), None);
    assert_eq!(own(&[(key("Name"), ScVal::U32(1))]), None);
    assert_eq!(own(&[]), None);
  }

  #[test]
  fn a_count_has_any_width() {
    let wide = |hi| ScVal::U128(UInt128Parts { hi, lo: 7 });
    for seven in [ScVal::U32(7), ScVal::U64(7), wide(0), made::int(7)] {
      assert_eq!(count(&seven), Ok(7));
    }
    for wrong in [ScVal::U64(1 << 32), wide(1), made::int(-1), ScVal::Void] {
      assert!(count(&wrong).is_err(), "{wrong:?}");
    }
    let map = made::record(&[("a", ScVal::U32(1)), ("b", ScVal::U32(2))]);
    assert_eq!(pairs(&map, 2).unwrap().count(), 2);
    assert!(pairs(&map, 1).is_err());
    assert!(pairs(&ScVal::Map(None), 1).is_err());
  }

  #[test]
  fn a_name_is_one_short_line() {
    let long = "a\0b\n".repeat(200);
    let name = name(&made::text(&long)).unwrap();
    assert_eq!(name, "ab".repeat(50));
  }
}
