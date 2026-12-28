//! Why a transaction failed, in the sentences of the site.

use std::collections::HashMap;

use serde::Deserialize;
use serde_json::Value;
use stellar_xdr::{
  ContractEventBody, ContractEventType, DiagnosticEvent, ScError, ScVal, TransactionResultResult,
};

use crate::error::{Error, Result};

const SENTENCES: &str = include_str!("../../../frontend/src/lib/failure-reasons.json");

// they only say that a contract ended early; what ended it is in the events
const ENDED_BY_HOST: [&str; 2] = ["trapped", "resource_limit_exceeded"];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sentences {
  transaction: HashMap<String, String>,
  operation: HashMap<String, String>,
  operation_of_type: HashMap<String, String>,
  built_in: HashMap<String, BuiltIn>,
  host_message: Vec<HostMessage>,
  host: HashMap<String, String>,
  host_of_type: HashMap<String, String>,
  unknown: Unknown,
}

#[derive(Debug, Deserialize)]
pub struct BuiltIn {
  pub name: String,
  pub reason: String,
}

#[derive(Debug, Deserialize)]
struct HostMessage {
  starts: String,
  reason: String,
}

#[derive(Debug, Deserialize)]
struct Unknown {
  transaction: String,
  operation: String,
  host: String,
}

impl Sentences {
  pub fn load() -> Result<Self> {
    Ok(serde_json::from_str(SENTENCES)?)
  }

  pub fn of_transaction(&self, code: &str) -> &str {
    let known = self.transaction.get(code);
    known.unwrap_or(&self.unknown.transaction)
  }

  pub fn of_operation(&self, refused: &Outcome) -> &str {
    let own = refused.kind.as_ref().and_then(|kind| {
      let key = format!("{}:{}", owner(kind), refused.code);
      self.operation_of_type.get(&key)
    });
    let known = own.or_else(|| self.operation.get(&refused.code));
    known.unwrap_or(&self.unknown.operation)
  }

  pub fn of_host(&self, error: &HostError) -> &str {
    // the host words some causes more exactly than its error code does
    let worded = self.host_message.iter();
    let worded = worded.filter(|known| error.message.starts_with(&known.starts));
    let worded = worded.map(|known| &known.reason).next();
    let known = worded
      .or_else(|| self.host.get(&format!("{}:{}", error.kind, error.code)))
      .or_else(|| self.host_of_type.get(&error.kind));
    known.unwrap_or(&self.unknown.host)
  }

  /// An error that the contracts built into the network share.
  pub fn built_in(&self, code: &str) -> Option<&BuiltIn> {
    self.built_in.get(code)
  }
}

/// What became of an operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
  /// None when it was refused before its own checks ran.
  pub kind: Option<String>,
  pub code: String,
}

impl Outcome {
  pub fn is_success(&self) -> bool {
    self.code == "success"
  }

  pub fn is_ended_by_host(&self) -> bool {
    self.kind.as_deref() == Some("invoke_host_function")
      && ENDED_BY_HOST.contains(&self.code.as_str())
  }

  /// The name as the protocol spells it.
  pub fn name(&self) -> String {
    match &self.kind {
      Some(kind) => format!("{}_{}", owner(kind), self.code).to_uppercase(),
      None => name_of(&self.code),
    }
  }
}

// a passive offer reports its outcome as a sell offer does
fn owner(kind: &str) -> &str {
  match kind {
    "create_passive_sell_offer" => "manage_sell_offer",
    other => other,
  }
}

/// `tx_bad_seq` as the protocol spells it: `txBAD_SEQ`.
pub fn name_of(code: &str) -> String {
  match code.split_once('_') {
    Some((start @ ("tx" | "op"), rest)) => format!("{start}{}", rest.to_uppercase()),
    _ => code.to_owned(),
  }
}

/// What became of a transaction, and of each operation if they ran at all.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcomes {
  pub code: String,
  pub operations: Vec<Outcome>,
}

impl Outcomes {
  pub fn read(result: &TransactionResultResult) -> Result<Self> {
    let result = serde_json::to_value(result)?;
    let (mut code, mut operations) = arm(&result)?;
    if let "tx_fee_bump_inner_failed" | "tx_fee_bump_inner_success" = code {
      let inner = operations.and_then(|pair| pair.get("result")?.get("result"));
      let inner = inner.ok_or_else(|| Error::Unexpected("a fee bump without a result".into()))?;
      (code, operations) = arm(inner)?;
    }
    let operations = operations.and_then(Value::as_array).into_iter().flatten();
    Ok(Self {
      code: code.to_owned(),
      operations: operations.map(outcome).collect::<Result<_>>()?,
    })
  }
}

fn outcome(result: &Value) -> Result<Outcome> {
  let (code, inner) = arm(result)?;
  let Some(inner) = inner.filter(|_| code == "op_inner") else {
    return Ok(Outcome {
      kind: None,
      code: code.to_owned(),
    });
  };
  let (kind, result) = arm(inner)?;
  let result = result.ok_or_else(|| Error::Unexpected(format!("{kind} without a result")))?;
  Ok(Outcome {
    kind: Some(kind.to_owned()),
    code: arm(result)?.0.to_owned(),
  })
}

// a union in the JSON form of XDR: its bare name, or its name and what it holds
fn arm(value: &Value) -> Result<(&str, Option<&Value>)> {
  if let Some(name) = value.as_str() {
    return Ok((name, None));
  }
  let entry = value.as_object().and_then(|fields| fields.iter().next());
  let (name, inner) = entry.ok_or_else(|| Error::Unexpected("a result without a name".into()))?;
  Ok((name, Some(inner)))
}

/// The error that ended a contract call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostError {
  /// The contract that raised it, or in which it happened.
  pub contract: Option<[u8; 32]>,
  /// `contract` for a number that the contract chose, or a part of the host.
  pub kind: String,
  pub code: String,
  pub message: String,
  pub values: Vec<ScVal>,
}

impl HostError {
  /// The one that ended the call. Errors that a contract caught are in the same
  /// events, so the search goes back from the end, through everything the last
  /// one passed on its way out.
  pub fn last(events: &[DiagnosticEvent]) -> Result<Option<Self>> {
    let mut passed = None;
    for event in events.iter().rev() {
      let Some(error) = Self::read(event)? else {
        continue;
      };
      if !is_passed_on(&error.message) {
        return Ok(Some(error));
      }
      passed = Some(error);
    }
    Ok(passed)
  }

  fn read(event: &DiagnosticEvent) -> Result<Option<Self>> {
    let ContractEventBody::V0(body) = &event.event.body;
    let [ScVal::Symbol(_), ScVal::Error(error), ..] = body.topics.as_slice() else {
      return Ok(None);
    };
    if event.event.type_ == ContractEventType::Contract {
      return Ok(None); // only the host can be trusted to say "error"
    }
    let (kind, code) = parts(error)?;
    let (first, values) = if let ScVal::Vec(Some(values)) = &body.data {
      let split = values.split_first();
      split.map_or((None, Vec::new()), |(first, rest)| {
        (Some(first), rest.to_vec())
      })
    } else {
      (Some(&body.data), Vec::new())
    };
    let message = match first {
      Some(ScVal::String(text)) => String::from_utf8_lossy(&text.0).into_owned(),
      Some(_) | None => String::new(),
    };
    let contract = event.event.contract_id.as_ref();
    Ok(Some(Self {
      contract: contract.map(|contract| contract.0.0),
      kind,
      code,
      message,
      values,
    }))
  }

  /// The number that the contract chose, with the contract.
  pub fn raised(&self) -> Option<([u8; 32], u32)> {
    let number = self.code.parse().ok().filter(|_| self.kind == "contract");
    self.contract.zip(number)
  }

  /// As the tools for contracts print it: `Error(Contract, #3)`.
  pub fn name(&self) -> String {
    let code = match self.kind.as_str() {
      "contract" => format!("#{}", self.code),
      _ => pascal(&self.code),
    };
    format!("Error({}, {code})", pascal(&self.kind))
  }
}

fn parts(error: &ScError) -> Result<(String, String)> {
  let value = serde_json::to_value(error)?;
  let (kind, code) = arm(&value)?;
  let code = match code {
    Some(Value::String(code)) => code.clone(),
    Some(code) => code.to_string(),
    None => return Err(Error::Unexpected(format!("{kind} without a code"))),
  };
  Ok((kind.to_owned(), code))
}

// the host repeats an error in every frame it passes through on its way out,
// and once more, with nothing to add, when it ends the whole call
fn is_passed_on(message: &str) -> bool {
  message.is_empty()
    || message.starts_with("escalating error to ")
    || message.starts_with("contract call failed")
    || message.starts_with("contract try_call failed")
}

fn pascal(name: &str) -> String {
  name.split('_').map(capital).collect()
}

fn capital(word: &str) -> String {
  let mut letters = word.chars();
  match letters.next() {
    Some(first) => first.to_uppercase().chain(letters).collect(),
    None => String::new(),
  }
}

/// The name of an error as words: `OutMinNotSatisfied` is "Out min not satisfied".
pub fn words(name: &str) -> String {
  let mut out = String::new();
  let mut last = ' ';
  for letter in name.chars() {
    let ends_word = last.is_ascii_lowercase() || last.is_ascii_digit();
    if letter.is_ascii_uppercase() && ends_word {
      out.push(' ');
    }
    out.push(if letter == '_' { ' ' } else { letter });
    last = letter;
  }
  capital(out.to_lowercase().trim())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_are_spelled_like_the_protocol_does() {
    assert_eq!(name_of("tx_bad_seq"), "txBAD_SEQ");
    assert_eq!(name_of("op_no_account"), "opNO_ACCOUNT");
    let passive = Outcome {
      kind: Some("create_passive_sell_offer".to_owned()),
      code: "underfunded".to_owned(),
    };
    assert_eq!(passive.name(), "MANAGE_SELL_OFFER_UNDERFUNDED");
    let sentences = Sentences::load().unwrap();
    assert_eq!(
      sentences.of_operation(&passive),
      "The account did not have enough of the asset it offered to sell."
    );
  }

  #[test]
  fn names_of_errors_become_words() {
    for (name, wanted) in [
      ("OutMinNotSatisfied", "Out min not satisfied"),
      ("not_enough", "Not enough"),
      ("E404Gone", "E404 gone"),
      ("NFTMissing", "Nftmissing"),
      ("", ""),
    ] {
      assert_eq!(words(name), wanted);
    }
  }
}
