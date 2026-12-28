//! One sentence for what an operation did, in the words of the site.
//!
//! It is made from the record of a Horizon server, of which any part can be
//! missing or wrong. What cannot be read is left out or said in general.
//! Whoever writes the sentence decides how an address or a token looks.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use stellar_xdr::{Limits, ReadXdr, ScVal};

use super::address::is_code;
use super::words::{count, exact, plain};

/// The largest amount there is, which is how a trustline says "no limit".
const NO_LIMIT: &str = "922337203685.4775807";

/// What a sentence is made of, with a space between any two.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
  Text(String),
  Address(String),
  /// Without an issuer it is XLM.
  Token {
    code: String,
    issuer: Option<String>,
    /// The sentence itself names the issuer.
    is_named: bool,
  },
}

// what needs no more than a few words: what it did, what it tried
const PLAIN: [(&str, &str, &str); 13] = [
  (
    "create_contract",
    "created a new contract",
    "create a new contract",
  ),
  (
    "upload_contract_code",
    "uploaded contract code",
    "upload contract code",
  ),
  (
    "extend_footprint_ttl",
    "paid to keep contract data for longer",
    "keep contract data for longer",
  ),
  (
    "restore_footprint",
    "brought back archived contract data",
    "bring back archived contract data",
  ),
  (
    "claim_claimable_balance",
    "claimed a payment that was waiting",
    "claim a payment that was waiting",
  ),
  (
    "liquidity_pool_deposit",
    "added tokens to a liquidity pool",
    "add tokens to a liquidity pool",
  ),
  (
    "liquidity_pool_withdraw",
    "took tokens out of a liquidity pool",
    "take tokens out of a liquidity pool",
  ),
  (
    "set_options",
    "changed the settings of its account",
    "change the settings of its account",
  ),
  (
    "manage_data",
    "changed a note on its account",
    "change a note on its account",
  ),
  (
    "bump_sequence",
    "raised its sequence number",
    "raise its sequence number",
  ),
  (
    "revoke_sponsorship",
    "changed who pays for a deposit",
    "change who pays for a deposit",
  ),
  (
    "clawback_claimable_balance",
    "performed clawback",
    "perform clawback",
  ),
  ("inflation", "performed inflation", "perform inflation"),
];

/// None for what is no operation at all.
pub fn sentence(record: &Value, others: u64) -> Option<Vec<Piece>> {
  let operation = Operation(record);
  let mut out = Sentence {
    pieces: Vec::new(),
    failed: record.get("transaction_successful") == Some(&Value::Bool(false)),
  };
  match operation.text("type")? {
    "payment" => {
      let sum = operation.sum("amount", "");
      out.who(operation.text("from"), "somebody");
      out.sent(sum, operation.text("to"));
    }
    "path_payment_strict_send" | "path_payment_strict_receive" => out.converted(&operation),
    "create_account" => {
      out.who(operation.text("funder"), "somebody");
      out.verb("created", "create");
      match (
        operation.text("account"),
        operation.amount("starting_balance"),
      ) {
        (Some(account), Some(amount)) => {
          out.say("account").who(Some(account), "").say("with");
          out.token(Some(amount), &Asset::xlm(), false);
        }
        _ => {
          out.say("an account");
        }
      }
    }
    "account_merge" => {
      out.who(operation.text("account").or(operation.source()), "somebody");
      let (did, tried) = ("closed its account and gave", "close its account and give");
      out.verb(did, tried).say("all its XLM to");
      out.who(operation.text("into"), "somebody");
    }
    "invoke_host_function" => out.called(&operation),
    "manage_sell_offer" | "create_passive_sell_offer" => out.offered(&operation, false),
    "manage_buy_offer" => out.offered(&operation, true),
    "create_claimable_balance" => {
      out.who(operation.source(), "somebody");
      out.verb("set aside", "set aside");
      let asset = operation.text("asset").and_then(Asset::written);
      match (operation.amount("amount"), asset) {
        (Some(amount), Some(asset)) => {
          out.token(Some(amount), &asset, false);
          out.say("for somebody to claim");
        }
        _ => {
          out.say("a payment to claim");
        }
      }
    }
    // told from the side of the holder, whose name begins the sentence
    "clawback" => {
      out.who(operation.text("from"), "somebody");
      let word = if out.failed { "nearly lost" } else { "lost" };
      out.say(word);
      match operation.sum("amount", "") {
        Some((amount, asset)) => out.token(Some(amount), &asset, false),
        None => out.say("tokens"),
      };
      out.say("to its issuer, who took it back");
    }
    "change_trust" => out.trusted(&operation),
    "set_trust_line_flags" | "allow_trust" => {
      out.who(operation.source(), "somebody");
      out.verb("changed", "change").say("what");
      out
        .who(operation.text("trustor"), "a holder")
        .say("may do with");
      match operation.asset("") {
        Some(asset) => out.token(None, &asset, false),
        None => out.say("its token"),
      };
    }
    "begin_sponsoring_future_reserves" => {
      out.who(operation.source(), "somebody");
      out.verb("began to pay", "pay").say("the deposits of");
      out.who(operation.text("sponsored_id"), "somebody");
    }
    "end_sponsoring_future_reserves" => {
      out.who(operation.source(), "somebody");
      out.verb("began", "begin");
      out.say("to pay its own deposits again, instead of");
      out.who(operation.text("begin_sponsor"), "somebody");
    }
    other => {
      out.who(operation.source(), "somebody");
      out.simply(other);
    }
  }
  if others > 0 {
    let ending = if others == 1 { "" } else { "s" };
    out.say(&format!("and {others} more operation{ending}"));
  }
  Some(out.pieces)
}

struct Asset {
  code: String,
  issuer: Option<String>,
}

impl Asset {
  fn xlm() -> Self {
    Self {
      code: "XLM".to_owned(),
      issuer: None,
    }
  }

  // "native" or "CODE:ISSUER"
  fn written(text: &str) -> Option<Self> {
    if text == "native" {
      return Some(Self::xlm());
    }
    let (code, issuer) = text.split_once(':')?;
    is_code(code).then(|| Self {
      code: code.to_owned(),
      issuer: Some(issuer.to_owned()),
    })
  }
}

type Sum = (String, Asset);

struct Operation<'a>(&'a Value);

impl<'a> Operation<'a> {
  fn text(&self, field: &str) -> Option<&'a str> {
    self.0.get(field)?.as_str()
  }

  fn source(&self) -> Option<&'a str> {
    self.text("source_account")
  }

  fn amount(&self, field: &str) -> Option<String> {
    exact(self.text(field)?)
  }

  fn asset(&self, prefix: &str) -> Option<Asset> {
    let field = |name: &str| self.text(&format!("{prefix}{name}"));
    if field("asset_type")? == "native" {
      return Some(Asset::xlm());
    }
    let code = field("asset_code").filter(|code| is_code(code))?;
    Some(Asset {
      code: code.to_owned(),
      issuer: Some(field("asset_issuer")?.to_owned()),
    })
  }

  fn sum(&self, field: &str, prefix: &str) -> Option<Sum> {
    Some((self.amount(field)?, self.asset(prefix)?))
  }

  fn is_nothing(&self, field: &str) -> bool {
    self
      .text(field)
      .is_some_and(|amount| exact(amount).as_deref() == Some("0"))
  }

  // the contract and the function are the first two things handed to the host
  fn parameter(&self, place: usize) -> Option<ScVal> {
    let value = self.0.get("parameters")?.get(place)?.get("value")?;
    let bytes = STANDARD.decode(value.as_str()?).ok()?;
    let limits = Limits {
      depth: 8,
      len: bytes.len(),
    };
    ScVal::from_xdr(bytes, limits).ok()
  }
}

struct Sentence {
  pieces: Vec<Piece>,
  /// Its transaction failed, so it is what was tried and not what happened.
  failed: bool,
}

impl Sentence {
  fn say(&mut self, text: &str) -> &mut Self {
    self.pieces.push(Piece::Text(text.to_owned()));
    self
  }

  fn verb(&mut self, did: &str, tried: &str) -> &mut Self {
    if self.failed {
      return self.say(&format!("tried to {tried}"));
    }
    self.say(did)
  }

  fn who(&mut self, address: Option<&str>, unknown: &str) -> &mut Self {
    match address {
      Some(address) => self.pieces.push(Piece::Address(address.to_owned())),
      None => self.pieces.push(Piece::Text(unknown.to_owned())),
    }
    self
  }

  fn token(&mut self, amount: Option<String>, asset: &Asset, is_named: bool) -> &mut Self {
    if let Some(amount) = amount {
      self.say(&amount);
    }
    self.pieces.push(Piece::Token {
      code: asset.code.clone(),
      issuer: asset.issuer.clone(),
      is_named,
    });
    self
  }

  fn sent(&mut self, sum: Option<Sum>, to: Option<&str>) {
    self.verb("sent", "send");
    match (sum, to) {
      (Some((amount, asset)), Some(to)) => {
        self.token(Some(amount), &asset, false);
        self.say("to").who(Some(to), "");
      }
      _ => {
        self.say("a payment");
      }
    }
  }

  // one asset in, another out. Landing on somebody else makes it a payment that
  // was converted on the way, and coming back as what it was makes it a trip
  // around the market
  fn converted(&mut self, operation: &Operation<'_>) {
    let (from, to) = (operation.text("from"), operation.text("to"));
    self.who(from, "somebody");
    // for a failed one Horizon says zero where the market would have decided,
    // and the limit that the sender set is the real figure
    let limit = |field: &str, word: &str| {
      let amount = self.failed.then(|| operation.amount(field)).flatten()?;
      Some(format!("{word} {amount}"))
    };
    let got = limit("destination_min", "at least").or_else(|| operation.amount("amount"));
    let gave = limit("source_max", "up to").or_else(|| operation.amount("source_amount"));
    let asset = operation.asset("");
    let source = operation.asset("source_");
    let steps = operation.0.get("path").and_then(Value::as_array);
    let steps = steps.map_or(0, Vec::len);
    let through = u64::try_from(steps)
      .ok()
      .filter(|steps| *steps > 0)
      .map(|steps| format!("through {}", count(steps, "other token")));
    let ((got, asset), (gave, source)) = match (got.zip(asset), gave.zip(source)) {
      (Some(got), Some(gave)) => (got, gave),
      (got, _) => return self.sent(got, to),
    };
    let is_same = asset.code == source.code && asset.issuer == source.issuer;
    let is_back = to == from;
    if is_same && !(is_back && steps > 0) {
      return self.sent(Some((got, asset)), to);
    }
    if is_same {
      self
        .verb("traded", "trade")
        .token(Some(gave), &source, false);
      self.say("in a circle").say(&through.unwrap_or_default());
      let word = if self.failed { "and get" } else { "and got" };
      self.say(word).token(Some(got), &asset, false).say("back");
      return;
    }
    self
      .verb("swapped", "swap")
      .token(Some(gave), &source, false);
    self.say("for").token(Some(got), &asset, false);
    if let Some(through) = through {
      self.say(&through);
    }
    if !is_back && to.is_some() {
      self.say("to").who(to, "");
    }
  }

  // a trustline is an account agreeing to hold a token, up to a limit; with a
  // limit of zero it is given up
  fn trusted(&mut self, operation: &Operation<'_>) {
    let holder = operation.text("trustor").or(operation.source());
    self.who(holder, "somebody");
    let issuer = operation.text("trustee").or(operation.text("asset_issuer"));
    let asset = operation.asset("");
    if asset.is_none() && issuer.is_some() {
      self.verb("changed", "change").say("a trustline");
      return;
    }
    let is_over = operation.is_nothing("limit");
    if is_over {
      self.verb("removed", "remove").say("the");
    } else {
      self.verb("trusted", "trust");
    }
    match &asset {
      Some(asset) => self.token(None, asset, true),
      None => self.say("a pool share"), // which has no issuer
    };
    if is_over {
      self.say("trustline");
    } else if let Some(limit) = operation.text("limit").filter(|limit| *limit != NO_LIMIT)
      && let Some(limit) = exact(limit)
    {
      self.say(&format!("up to {limit}"));
    }
    if issuer.is_some() {
      let word = if is_over { "issued by" } else { "from" };
      self.say(word).who(issuer, "");
    }
  }

  // an offer names both sides and the rate between them
  fn offered(&mut self, operation: &Operation<'_>, is_purchase: bool) {
    self.who(operation.source(), "somebody");
    let sold = operation.asset("selling_");
    let bought = operation.asset("buying_");
    let (Some(sold), Some(bought), Some(amount)) = (sold, bought, operation.amount("amount"))
    else {
      self.verb("placed", "place").say("a DEX offer");
      return;
    };
    // an offer of nothing is how one is withdrawn
    if operation.is_nothing("amount") {
      self.verb("cancelled", "cancel").say("its offer of");
      self.token(None, &sold, false).say("for");
      self.token(None, &bought, false);
      return;
    }
    if is_purchase {
      self.verb("offered to buy", "buy");
      self.token(Some(amount), &bought, false).say("with");
      self.token(None, &sold, false);
    } else {
      self.verb("offered", "offer");
      self.token(Some(amount), &sold, false).say("for");
      self.token(None, &bought, false);
    }
    if let Some(price) = operation.amount("price") {
      self.say(&format!("at {price}"));
    }
  }

  fn called(&mut self, operation: &Operation<'_>) {
    self.who(operation.source(), "somebody");
    let kind = operation.text("function").unwrap_or_default();
    if kind.contains("CreateContract") {
      return self.simply("create_contract");
    }
    if kind.contains("UploadContractWasm") {
      return self.simply("upload_contract_code");
    }
    let is_name = |byte: &u8| byte.is_ascii_alphanumeric() || *byte == b'_';
    let function = match operation.parameter(1) {
      Some(ScVal::Symbol(name)) if !name.is_empty() && name.iter().all(is_name) => {
        Some(name.to_string())
      }
      _ => None,
    };
    let contract = match operation.parameter(0) {
      Some(ScVal::Address(address)) => Some(address.to_string()),
      _ => None,
    };
    self.verb("called", "call");
    self
      .say(function.as_deref().unwrap_or("a function"))
      .say("on");
    self.who(contract.as_deref(), "a contract");
  }

  fn simply(&mut self, kind: &str) {
    if let Some((_, did, tried)) = PLAIN.iter().find(|(name, ..)| *name == kind) {
      self.verb(did, tried);
      return;
    }
    // an operation that is newer than this program
    let name = plain(&kind.replace('_', " "), 40).to_lowercase();
    self.verb(&format!("performed {name}"), &format!("perform {name}"));
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn a_record_can_lack_anything() {
    assert_eq!(sentence(&json!({}), 0), None);
    assert_eq!(sentence(&json!("payment"), 0), None);
    assert_eq!(sentence(&json!({"type": 7}), 0), None);
    let kinds = PLAIN.iter().map(|(kind, ..)| *kind).chain([
      "payment",
      "path_payment_strict_send",
      "path_payment_strict_receive",
      "create_account",
      "account_merge",
      "invoke_host_function",
      "manage_sell_offer",
      "manage_buy_offer",
      "create_claimable_balance",
      "clawback",
      "change_trust",
      "allow_trust",
      "begin_sponsoring_future_reserves",
      "end_sponsoring_future_reserves",
    ]);
    for kind in kinds {
      let pieces = sentence(&json!({"type": kind, "amount": {}, "path": 7}), 0).unwrap();
      let words = |piece: &Piece| matches!(piece, Piece::Text(text) if !text.is_empty());
      assert!(pieces.iter().all(words), "{kind}: {pieces:?}");
    }
  }

  #[test]
  fn a_call_that_cannot_be_read_is_told_in_general() {
    let deep = STANDARD.encode([0, 0, 0, 16, 0, 0, 0, 1, 0, 0, 0, 1].repeat(50));
    for value in ["", "%%%", "AAAA", deep.as_str()] {
      let record = json!({
        "type": "invoke_host_function",
        "source_account": "GABC",
        "parameters": [{"value": value}, {"value": value}],
      });
      let texts: Vec<Piece> = ["called", "a function", "on", "a contract"]
        .map(|text| Piece::Text(text.to_owned()))
        .to_vec();
      assert_eq!(
        sentence(&record, 0).unwrap().get(1..),
        Some(texts.as_slice())
      );
    }
  }
}
