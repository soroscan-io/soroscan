use stellar_strkey::ed25519::PublicKey;
use stellar_xdr::{
  AccountId, AlphaNum4, AlphaNum12, Asset, AssetCode4, AssetCode12, ContractEvent,
  ContractEventBody, ContractEventType, ContractId, ContractIdPreimage, DiagnosticEvent, Hash,
  HashIdPreimage, HashIdPreimageContractId, PublicKey as Key, ScAddress, ScVal, TransactionEvent,
  Uint256,
};

use crate::error::{Error, Result};
use crate::history::model::{Address, Token};
use crate::verify::sha256;

/// Hash of "Public Global Stellar Network ; September 2015".
pub const PUBNET: [u8; 32] = [
  0x7a, 0xc3, 0x39, 0x97, 0x54, 0x4e, 0x31, 0x75, 0xd2, 0x66, 0xbd, 0x02, 0x24, 0x39, 0xb2, 0x2c,
  0xdb, 0x16, 0x50, 0x8c, 0x01, 0x16, 0x3f, 0x26, 0xe5, 0xcb, 0x2a, 0x3e, 0x10, 0x45, 0xa9, 0x79,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MovementKind {
  Transfer,
  Mint,
  Burn,
  Clawback,
}

/// A token event: some amount of a token changed hands, appeared or vanished.
/// A side that is a claimable balance is None, like one that does not exist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Movement {
  pub kind: MovementKind,
  pub token: Token,
  pub from: Option<Address>,
  pub to: Option<Address>,
  pub amount: i128,
}

/// A token event with its sides as they stand there.
pub struct TokenEvent<'a> {
  pub kind: MovementKind,
  pub token: Token,
  pub from: Option<&'a ScAddress>,
  pub to: Option<&'a ScAddress>,
  pub amount: i128,
}

pub fn movement(event: &ContractEvent) -> Result<Option<Movement>> {
  let event = token_event(event)?;
  Ok(event.map(|event| Movement {
    kind: event.kind,
    token: event.token,
    from: event.from.and_then(Address::of),
    to: event.to.and_then(Address::of),
    amount: event.amount,
  }))
}

/// None for every other event, also for one that has the name of a token event
/// but moves no amount, such as a unique item.
pub fn token_event(event: &ContractEvent) -> Result<Option<TokenEvent<'_>>> {
  if event.type_ != ContractEventType::Contract {
    return Ok(None);
  }
  let ContractEventBody::V0(body) = &event.body;
  let Some((ScVal::Symbol(name), parties)) = body.topics.split_first() else {
    return Ok(None);
  };
  let (Some(kind), Some(contract), Some(amount)) = (
    movement_kind(name.0.as_slice()),
    &event.contract_id,
    moved_amount(&body.data),
  ) else {
    return Ok(None);
  };
  let Some((from, to)) = sides(kind, parties) else {
    return Ok(None);
  };
  Ok(Some(TokenEvent {
    kind,
    token: token_of(contract, parties)?,
    from,
    to,
    amount,
  }))
}

fn movement_kind(name: &[u8]) -> Option<MovementKind> {
  match name {
    b"transfer" => Some(MovementKind::Transfer),
    b"mint" => Some(MovementKind::Mint),
    b"burn" => Some(MovementKind::Burn),
    b"clawback" => Some(MovementKind::Clawback),
    _ => None,
  }
}

type Sides<'a> = (Option<&'a ScAddress>, Option<&'a ScAddress>);

// the old form of a mint or clawback names the admin before the holder
fn sides(kind: MovementKind, parties: &[ScVal]) -> Option<Sides<'_>> {
  let addresses: Vec<&ScAddress> = parties.iter().map_while(address).collect();
  match (kind, addresses.as_slice()) {
    (MovementKind::Transfer, [from, to]) => Some((Some(from), Some(to))),
    (MovementKind::Mint, [to] | [_, to]) => Some((None, Some(to))),
    (MovementKind::Burn, [from]) | (MovementKind::Clawback, [from] | [_, from]) => {
      Some((Some(from), None))
    }
    (
      MovementKind::Transfer | MovementKind::Mint | MovementKind::Burn | MovementKind::Clawback,
      _,
    ) => None,
  }
}

fn address(value: &ScVal) -> Option<&ScAddress> {
  if let ScVal::Address(address) = value {
    return Some(address);
  }
  None
}

fn moved_amount(data: &ScVal) -> Option<i128> {
  if let ScVal::I128(parts) = data {
    return Some(parts.into());
  }
  let ScVal::Map(Some(fields)) = data else {
    return None;
  };
  let amount = fields
    .iter()
    .find_map(|field| match (&field.key, &field.val) {
      (ScVal::Symbol(name), ScVal::I128(parts)) if name.0.as_slice() == b"amount" => Some(parts),
      _ => None,
    });
  amount.map(i128::from)
}

// any contract can write the name of an asset into its event, so the name
// counts only when the event comes from the contract of that asset
fn token_of(contract: &ContractId, topics: &[ScVal]) -> Result<Token> {
  if let Some(ScVal::String(name)) = topics.last()
    && let Some(asset) = asset_named(name.0.as_slice())
    && contract_of(ContractIdPreimage::Asset(asset.clone()))? == contract.0.0
  {
    return Ok(Token::from(&asset));
  }
  Ok(Token::Contract(contract.0.0))
}

fn asset_named(name: &[u8]) -> Option<Asset> {
  if name == b"native" {
    return Some(Asset::Native);
  }
  let (code, issuer) = std::str::from_utf8(name).ok()?.split_once(':')?;
  let PublicKey(issuer) = issuer.parse().ok()?;
  let issuer = AccountId(Key::PublicKeyTypeEd25519(Uint256(issuer)));
  if let Some(code) = padded(code) {
    return Some(Asset::CreditAlphanum4(AlphaNum4 {
      asset_code: AssetCode4(code),
      issuer,
    }));
  }
  Some(Asset::CreditAlphanum12(AlphaNum12 {
    asset_code: AssetCode12(padded(code)?),
    issuer,
  }))
}

fn padded<const N: usize>(code: &str) -> Option<[u8; N]> {
  let mut out = [0; N];
  out.get_mut(..code.len())?.copy_from_slice(code.as_bytes());
  Some(out)
}

/// Address of the contract that a creation with this input makes.
pub fn contract_of(contract_id_preimage: ContractIdPreimage) -> Result<[u8; 32]> {
  let preimage = HashIdPreimage::ContractId(HashIdPreimageContractId {
    network_id: Hash(PUBNET),
    contract_id_preimage,
  });
  sha256(&preimage)
}

/// A call of a contract as the host logs it. The type is checked because a
/// contract can emit an event with the same topics under its own name.
pub fn function_call(event: &DiagnosticEvent) -> Option<([u8; 32], &[u8])> {
  let ContractEventBody::V0(body) = &event.event.body;
  let [
    ScVal::Symbol(label),
    ScVal::Bytes(contract),
    ScVal::Symbol(function),
  ] = body.topics.as_slice()
  else {
    return None;
  };
  if event.event.type_ != ContractEventType::Diagnostic || label.0.as_slice() != b"fn_call" {
    return None;
  }
  Some((
    contract.0.as_slice().try_into().ok()?,
    function.0.as_slice(),
  ))
}

/// What a transaction paid in the end, the charge less the refund. The result
/// is no source for it: for some fee bumps it leaves out the refund.
pub fn fee(events: &[TransactionEvent]) -> Result<i64> {
  let mut amounts = events.iter().filter_map(|event| {
    let ContractEventBody::V0(body) = &event.event.body;
    match body.topics.first() {
      Some(ScVal::Symbol(name)) if name.0.as_slice() == b"fee" => moved_amount(&body.data),
      _ => None,
    }
  });
  let fee = amounts.try_fold(0, i128::checked_add);
  let fee = fee.and_then(|fee| i64::try_from(fee).ok());
  fee.ok_or_else(|| Error::Unexpected("it paid a fee beyond all coins".to_owned()))
}

#[cfg(test)]
mod tests {
  use super::*;
  use stellar_xdr::{
    ClaimableBalanceId, ContractEventV0, ExtensionPoint, Int128Parts, MuxedEd25519Account, PoolId,
    ScBytes, ScMap, ScMapEntry, ScString, ScSymbol, TransactionEventStage, UInt128Parts,
  };

  const USDC: &str = "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

  fn symbol(text: &str) -> ScVal {
    ScVal::Symbol(ScSymbol(text.try_into().unwrap()))
  }

  fn string(text: &str) -> ScVal {
    ScVal::String(ScString(text.try_into().unwrap()))
  }

  fn holder(id: u8) -> ScVal {
    let key = Key::PublicKeyTypeEd25519(Uint256([id; 32]));
    ScVal::Address(ScAddress::Account(AccountId(key)))
  }

  fn amount(value: i128) -> ScVal {
    ScVal::from(value)
  }

  fn event(contract: [u8; 32], topics: Vec<ScVal>, data: ScVal) -> ContractEvent {
    ContractEvent {
      ext: ExtensionPoint::V0,
      contract_id: Some(ContractId(Hash(contract))),
      type_: ContractEventType::Contract,
      body: ContractEventBody::V0(ContractEventV0 {
        topics: topics.try_into().unwrap(),
        data,
      }),
    }
  }

  fn usdc_contract() -> [u8; 32] {
    let asset = asset_named(USDC.as_bytes()).unwrap();
    contract_of(ContractIdPreimage::Asset(asset)).unwrap()
  }

  #[test]
  fn knows_the_contracts_of_two_assets() {
    let native = contract_of(ContractIdPreimage::Asset(Asset::Native)).unwrap();
    for (contract, wanted) in [
      (
        native,
        "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
      ),
      (
        usdc_contract(),
        "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      ),
    ] {
      assert_eq!(Address::Contract(contract).to_string(), wanted);
    }
  }

  #[test]
  fn believes_a_name_only_from_its_own_contract() {
    let topics = vec![symbol("transfer"), holder(1), holder(2), string(USDC)];
    let real = event(usdc_contract(), topics.clone(), amount(5));
    let forged = event([9; 32], topics, amount(5));
    let token = |event| movement(event).unwrap().unwrap().token;
    assert!(matches!(token(&real), Token::Credit4 { code, .. } if &code == b"USDC"));
    assert_eq!(token(&forged), Token::Contract([9; 32]));
  }

  #[test]
  fn reads_both_forms_of_a_mint() {
    let holder_address = Some(Address::Account([2; 32]));
    for topics in [
      vec![symbol("mint"), holder(2)],
      vec![symbol("mint"), holder(1), holder(2)],
    ] {
      let found = movement(&event([9; 32], topics, amount(7)))
        .unwrap()
        .unwrap();
      assert_eq!((found.from, found.to), (None, holder_address));
      assert_eq!((found.kind, found.amount), (MovementKind::Mint, 7));
    }
  }

  #[test]
  fn finds_the_amount_beside_a_muxed_id() {
    let field = |name: &str, val| ScMapEntry {
      key: symbol(name),
      val,
    };
    let topics = vec![symbol("transfer"), holder(1), holder(2)];
    let fields = vec![
      field("amount", amount(-3)),
      field("to_muxed_id", ScVal::U64(8)),
    ];
    let data = ScVal::Map(Some(ScMap(fields.try_into().unwrap())));
    let found = movement(&event([9; 32], topics, data)).unwrap().unwrap();
    assert_eq!(found.amount, -3);
  }

  #[test]
  fn an_event_without_an_amount_moves_nothing() {
    let topics = vec![symbol("transfer"), holder(1), holder(2)];
    let unsigned = ScVal::U128(UInt128Parts { hi: 0, lo: 1 });
    for data in [ScVal::U32(4), ScVal::Void, unsigned] {
      assert_eq!(
        movement(&event([9; 32], topics.clone(), data)).unwrap(),
        None
      );
    }
    let approve = event([9; 32], vec![symbol("approve"), holder(1)], amount(1));
    assert_eq!(movement(&approve).unwrap(), None);
  }

  #[test]
  fn names_the_account_behind_a_muxed_one_and_no_claimable_balance() {
    let muxed = ScAddress::MuxedAccount(MuxedEd25519Account {
      id: 77,
      ed25519: Uint256([3; 32]),
    });
    let balance =
      ScAddress::ClaimableBalance(ClaimableBalanceId::ClaimableBalanceIdTypeV0(Hash([4; 32])));
    let pool = ScAddress::LiquidityPool(PoolId(Hash([5; 32])));
    for (address, wanted) in [
      (muxed, Some(Address::Account([3; 32]))),
      (balance, None),
      (pool, Some(Address::Pool([5; 32]))),
    ] {
      let topics = vec![symbol("transfer"), ScVal::Address(address), holder(2)];
      let found = movement(&event([9; 32], topics, amount(1)))
        .unwrap()
        .unwrap();
      assert_eq!(found.from, wanted);
    }
  }

  #[test]
  fn a_contract_cannot_forge_a_call() {
    let topics = vec![
      symbol("fn_call"),
      ScVal::Bytes(ScBytes(vec![6; 32].try_into().unwrap())),
      symbol("swap"),
    ];
    let mut call = DiagnosticEvent {
      in_successful_contract_call: true,
      event: event([9; 32], topics, amount(0)),
    };
    assert_eq!(function_call(&call), None);
    call.event.type_ = ContractEventType::Diagnostic;
    assert_eq!(function_call(&call), Some(([6; 32], b"swap".as_slice())));
  }

  #[test]
  fn a_refund_lowers_the_fee() {
    let entry = |stage, name, value| TransactionEvent {
      stage,
      event: event([9; 32], vec![symbol(name), holder(1)], amount(value)),
    };
    let events = [
      entry(TransactionEventStage::BeforeAllTxs, "fee", 500),
      entry(TransactionEventStage::AfterTx, "other", 7),
      entry(TransactionEventStage::AfterAllTxs, "fee", -120),
    ];
    assert_eq!(fee(&events).unwrap(), 380);
  }

  #[test]
  fn a_fee_is_exact_or_an_error() {
    let most = i128::from(i64::MAX);
    for (amounts, wanted) in [
      (vec![], Some(0)),
      (vec![most, 1, -1], Some(i64::MAX)),
      (vec![most, 1], None),
      (vec![-most, -1], Some(i64::MIN)),
      (vec![-most, -2], None),
      (vec![i128::MAX, 1, i128::MIN], None),
    ] {
      let entry = |value| TransactionEvent {
        stage: TransactionEventStage::BeforeAllTxs,
        event: event([9; 32], vec![symbol("fee"), holder(1)], amount(value)),
      };
      let events: Vec<_> = amounts.into_iter().map(entry).collect();
      assert_eq!(fee(&events).ok(), wanted);
    }
  }

  #[test]
  fn amounts_keep_all_128_bits() {
    let parts = Int128Parts {
      hi: i64::MIN,
      lo: 0,
    };
    assert_eq!(moved_amount(&ScVal::I128(parts)), Some(i128::MIN));
  }
}
