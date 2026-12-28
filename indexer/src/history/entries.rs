use std::collections::hash_map::Entry;

use foldhash::HashMap;
use stellar_xdr::{
  ContractDataDurability, ContractExecutable, ContractIdPreimage, HostFunction, LedgerEntry,
  LedgerEntryChange, LedgerEntryData, LedgerFootprint, LedgerKey, OperationBody, ScAddress, ScVal,
  SorobanAuthorizedFunction, SorobanAuthorizedInvocation,
};

use crate::error::{Error, Result};
use crate::history::events::contract_of;
use crate::history::model::{Address, LifeEvent, Program, Subject};
use crate::history::operation::Step;
use crate::network::Network;
use crate::verify::sha256;

/// What a transaction did to the lives of contracts and codes, in the order of
/// their places. The network lets it touch nothing but what its footprint
/// names.
pub fn life_events(
  ledger: u32,
  steps: &[Step<'_>],
  footprint: Option<&LedgerFootprint>,
) -> Result<Vec<LifeEvent>> {
  let mut changes = Changes {
    ledger,
    instances: HashMap::default(),
    codes: HashMap::default(),
    lives: HashMap::default(),
  };
  let outcomes = steps.iter().filter_map(|step| step.outcome.as_ref());
  for change in outcomes.flat_map(|outcome| outcome.changes) {
    changes.add(change)?;
  }
  let mut events = Vec::new();
  if changes.are_none() {
    return Ok(events);
  }
  if let Some(footprint) = footprint {
    for key in footprint.read_only.iter().chain(&*footprint.read_write) {
      match subject_of(key) {
        Some(Subject::Contract(contract)) => {
          changes.take_contract(key, contract, steps, &mut events)?;
        }
        Some(Subject::Code(code)) => events.extend(changes.take_code(key, code)?),
        None => {}
      }
    }
  }
  if !changes.instances.is_empty() || !changes.codes.is_empty() {
    return Err(unexpected(
      "a contract or code changed outside of the footprint",
    ));
  }
  events.sort_unstable_by_key(LifeEvent::place);
  Ok(events)
}

fn unexpected(reason: &str) -> Error {
  Error::Unexpected(reason.to_owned())
}

fn subject_of(key: &LedgerKey) -> Option<Subject> {
  match key {
    LedgerKey::ContractCode(key) => Some(Subject::Code(key.hash.0)),
    LedgerKey::ContractData(key) => {
      instance_of(&key.contract, &key.key, key.durability).map(Subject::Contract)
    }
    LedgerKey::Account(_)
    | LedgerKey::Trustline(_)
    | LedgerKey::Offer(_)
    | LedgerKey::Data(_)
    | LedgerKey::ClaimableBalance(_)
    | LedgerKey::LiquidityPool(_)
    | LedgerKey::ConfigSetting(_)
    | LedgerKey::Ttl(_) => None,
  }
}

// The contract whose instance has this key. Who writes a footprint can also
// name keys that look like one and belong to nothing.
fn instance_of(
  contract: &ScAddress,
  key: &ScVal,
  durability: ContractDataDurability,
) -> Option<[u8; 32]> {
  if let ScAddress::Contract(contract) = contract
    && *key == ScVal::LedgerKeyContractInstance
    && durability == ContractDataDurability::Persistent
  {
    return Some(contract.0.0);
  }
  None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Form {
  State,
  Created,
  Updated,
  Restored,
}

/// An entry before and after a transaction.
#[derive(Debug, Clone, Copy)]
struct Change<T> {
  /// None for a new one.
  before: Option<T>,
  after: T,
  restored: bool,
}

// A restored entry can come with the value from before, and an update follows.
fn note<T: Copy>(
  known: &mut HashMap<[u8; 32], Change<T>>,
  key: [u8; 32],
  form: Form,
  value: T,
) -> Result<()> {
  let restored = form == Form::Restored;
  match known.entry(key) {
    Entry::Occupied(mut entry) => {
      let change = entry.get_mut();
      change.after = value;
      change.restored |= restored;
    }
    Entry::Vacant(entry) => {
      let before = match form {
        Form::State | Form::Restored => Some(value),
        Form::Created => None,
        Form::Updated => return Err(unexpected("an entry changed without its state before")),
      };
      entry.insert(Change {
        before,
        after: value,
        restored,
      });
    }
  }
  Ok(())
}

/// What a transaction changed that can say something about a life.
struct Changes<'a> {
  ledger: u32,
  instances: HashMap<[u8; 32], Change<&'a ContractExecutable>>,
  codes: HashMap<[u8; 32], Change<()>>,
  /// Until when an entry lives, by the hash of its key.
  lives: HashMap<[u8; 32], Change<u32>>,
}

impl<'a> Changes<'a> {
  fn are_none(&self) -> bool {
    self.instances.is_empty() && self.codes.is_empty() && self.lives.is_empty()
  }

  fn add(&mut self, change: &'a LedgerEntryChange) -> Result<()> {
    match change {
      LedgerEntryChange::State(entry) => self.add_entry(Form::State, entry),
      LedgerEntryChange::Created(entry) => self.add_entry(Form::Created, entry),
      LedgerEntryChange::Updated(entry) => self.add_entry(Form::Updated, entry),
      LedgerEntryChange::Restored(entry) => self.add_entry(Form::Restored, entry),
      LedgerEntryChange::Removed(key) if subject_of(key).is_some() => {
        Err(unexpected("a contract or code was removed"))
      }
      LedgerEntryChange::Removed(_) => Ok(()),
    }
  }

  fn add_entry(&mut self, form: Form, entry: &'a LedgerEntry) -> Result<()> {
    match &entry.data {
      LedgerEntryData::ContractData(data) => {
        let Some(contract) = instance_of(&data.contract, &data.key, data.durability) else {
          return Ok(());
        };
        let ScVal::ContractInstance(instance) = &data.val else {
          return Err(unexpected("the instance of a contract is none"));
        };
        note(&mut self.instances, contract, form, &instance.executable)
      }
      LedgerEntryData::ContractCode(code) => note(&mut self.codes, code.hash.0, form, ()),
      LedgerEntryData::Ttl(life) => {
        let until = life.live_until_ledger_seq;
        note(&mut self.lives, life.key_hash.0, form, until)
      }
      LedgerEntryData::Account(_)
      | LedgerEntryData::Trustline(_)
      | LedgerEntryData::Offer(_)
      | LedgerEntryData::Data(_)
      | LedgerEntryData::ClaimableBalance(_)
      | LedgerEntryData::LiquidityPool(_)
      | LedgerEntryData::ConfigSetting(_) => Ok(()),
    }
  }

  fn take_contract(
    &mut self,
    key: &LedgerKey,
    contract: [u8; 32],
    steps: &[Step<'_>],
    events: &mut Vec<LifeEvent>,
  ) -> Result<()> {
    let instance = self.instances.remove(&contract);
    if let Some(instance) = &instance {
      let program = Program::of(instance.after)?;
      match instance.before {
        None => {
          events.push(LifeEvent::Created {
            contract,
            program,
            until: self.take_new_life(key)?,
            deployer: deployer(steps, contract)?,
          });
          return Ok(());
        }
        Some(before) if before != instance.after => {
          let before = Program::of(before)?;
          events.push(LifeEvent::Changed {
            contract,
            program,
            before,
          });
        }
        Some(_) => {}
      }
    }
    let restored = instance.is_some_and(|instance| instance.restored);
    events.extend(self.take_longer_life(key, Subject::Contract(contract), restored)?);
    Ok(())
  }

  fn take_code(&mut self, key: &LedgerKey, code: [u8; 32]) -> Result<Option<LifeEvent>> {
    let entry = self.codes.remove(&code);
    if entry.is_some_and(|entry| entry.before.is_none()) {
      let until = self.take_new_life(key)?;
      return Ok(Some(LifeEvent::Uploaded { code, until }));
    }
    let restored = entry.is_some_and(|entry| entry.restored);
    self.take_longer_life(key, Subject::Code(code), restored)
  }

  fn take_life(&mut self, key: &LedgerKey) -> Result<Option<Change<u32>>> {
    if self.lives.is_empty() {
      return Ok(None);
    }
    let life = self.lives.remove(&sha256(key)?);
    if life.is_some_and(|life| life.after < self.ledger) {
      return Err(unexpected("the life of a contract or code is over already"));
    }
    Ok(life)
  }

  fn take_new_life(&mut self, key: &LedgerKey) -> Result<u32> {
    let life = self.take_life(key)?;
    let life = life.ok_or_else(|| unexpected("a new contract or code has no life"))?;
    Ok(life.after)
  }

  // of a subject that was there before
  fn take_longer_life(
    &mut self,
    key: &LedgerKey,
    subject: Subject,
    restored: bool,
  ) -> Result<Option<LifeEvent>> {
    let Some(life) = self.take_life(key)? else {
      if restored {
        return Err(unexpected("a restored contract or code has no life"));
      }
      return Ok(None);
    };
    let until = life.after;
    let was_over = life.before.is_some_and(|before| before < self.ledger);
    if restored || life.restored || was_over {
      return Ok(Some(LifeEvent::Restored { subject, until }));
    }
    match life.before {
      Some(before) if before < until => Ok(Some(LifeEvent::Extended { subject, until })),
      Some(before) if before == until => Ok(None),
      Some(_) => Err(unexpected("a contract or code lives shorter than before")),
      None => Err(unexpected(
        "a contract or code that is not new has a new life",
      )),
    }
  }
}

// Whose address that of a new contract is made from. A contract that ran can
// make one by itself, and that of a token is made from the token.
fn deployer(steps: &[Step<'_>], contract: [u8; 32]) -> Result<Option<Address>> {
  for preimage in steps.iter().flat_map(|step| preimages(step.body)) {
    if let ContractIdPreimage::Address(from) = preimage
      && contract_of(Network::Mainnet, preimage.clone())? == contract
    {
      let deployer = Address::of(&from.address);
      return match deployer {
        Some(_) => Ok(deployer),
        None => Err(unexpected("the deployer of a contract is nobody")),
      };
    }
  }
  Ok(None)
}

// what an operation or those who signed it name as the source of an address
fn preimages(body: &OperationBody) -> Vec<&ContractIdPreimage> {
  let OperationBody::InvokeHostFunction(op) = body else {
    return Vec::new();
  };
  let mut preimages = match &op.host_function {
    HostFunction::CreateContract(creation) => vec![&creation.contract_id_preimage],
    HostFunction::CreateContractV2(creation) => vec![&creation.contract_id_preimage],
    HostFunction::InvokeContract(_) | HostFunction::UploadContractWasm(_) => Vec::new(),
  };
  for entry in op.auth.iter() {
    add_signed(&entry.root_invocation, &mut preimages);
  }
  preimages
}

fn add_signed<'a>(
  invocation: &'a SorobanAuthorizedInvocation,
  preimages: &mut Vec<&'a ContractIdPreimage>,
) {
  match &invocation.function {
    SorobanAuthorizedFunction::ContractFn(_) => {}
    SorobanAuthorizedFunction::CreateContractHostFn(creation) => {
      preimages.push(&creation.contract_id_preimage);
    }
    SorobanAuthorizedFunction::CreateContractV2HostFn(creation) => {
      preimages.push(&creation.contract_id_preimage);
    }
  }
  for nested in invocation.sub_invocations.iter() {
    add_signed(nested, preimages);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::history::operation::Outcome;
  use sha2::{Digest, Sha256};
  use stellar_xdr::{
    AccountId, Asset, ContractCodeEntry, ContractDataEntry, ContractExecutableExternalRef,
    ContractId, ContractIdPreimageFromAddress, CreateContractArgs, CreateContractArgsV2, Hash,
    InvokeContractArgs, InvokeHostFunctionOp, LedgerKeyContractData, Limits, OperationResultTr,
    PublicKey, ScContractInstance, ScString, SorobanAuthorizationEntry, TtlEntry, Uint256,
    WriteXdr,
  };

  const LEDGER: u32 = 100;
  const CONTRACT: [u8; 32] = [7; 32];
  const CODE: [u8; 32] = [8; 32];

  fn entry(data: LedgerEntryData) -> LedgerEntry {
    LedgerEntry {
      data,
      ..LedgerEntry::default()
    }
  }

  fn wasm(number: u8) -> ContractExecutable {
    ContractExecutable::Wasm(Hash([number; 32]))
  }

  fn instance_with(contract: [u8; 32], executable: ContractExecutable) -> LedgerEntry {
    entry(LedgerEntryData::ContractData(ContractDataEntry {
      contract: ScAddress::Contract(ContractId(Hash(contract))),
      key: ScVal::LedgerKeyContractInstance,
      durability: ContractDataDurability::Persistent,
      val: ScVal::ContractInstance(ScContractInstance {
        executable,
        storage: None,
      }),
      ..ContractDataEntry::default()
    }))
  }

  fn instance(executable: ContractExecutable) -> LedgerEntry {
    instance_with(CONTRACT, executable)
  }

  fn code() -> LedgerEntry {
    entry(LedgerEntryData::ContractCode(ContractCodeEntry {
      hash: Hash(CODE),
      ..ContractCodeEntry::default()
    }))
  }

  fn life_of(other: &LedgerEntry, until: u32) -> LedgerEntry {
    let key = other.to_key().to_xdr(Limits::none()).unwrap();
    entry(LedgerEntryData::Ttl(TtlEntry {
      key_hash: Hash(Sha256::digest(key).into()),
      live_until_ledger_seq: until,
    }))
  }

  fn state(entry: LedgerEntry) -> LedgerEntryChange {
    LedgerEntryChange::State(entry)
  }

  fn created(entry: LedgerEntry) -> LedgerEntryChange {
    LedgerEntryChange::Created(entry)
  }

  fn updated(entry: LedgerEntry) -> LedgerEntryChange {
    LedgerEntryChange::Updated(entry)
  }

  fn restored(entry: LedgerEntry) -> LedgerEntryChange {
    LedgerEntryChange::Restored(entry)
  }

  fn read_with(
    body: &OperationBody,
    changes: &[LedgerEntryChange],
    [read_only, read_write]: [&[LedgerKey]; 2],
  ) -> Result<Vec<LifeEvent>> {
    let result = OperationResultTr::default();
    let step = Step {
      source: Address::Account([1; 32]),
      body,
      outcome: Some(Outcome {
        result: &result,
        changes,
        movements: Vec::new(),
      }),
    };
    let footprint = LedgerFootprint {
      read_only: read_only.to_vec().try_into().unwrap(),
      read_write: read_write.to_vec().try_into().unwrap(),
    };
    life_events(LEDGER, &[step], Some(&footprint))
  }

  // of an operation that names no deployer
  fn read(changes: &[LedgerEntryChange], keys: &[LedgerKey]) -> Result<Vec<LifeEvent>> {
    let body = OperationBody::Inflation;
    let events = read_with(&body, changes, [keys, &[]]);
    let written = read_with(&body, changes, [&[], keys]);
    assert_eq!(events.is_err(), written.is_err());
    if let (Ok(events), Ok(written)) = (&events, written) {
      assert_eq!(*events, written);
    }
    events
  }

  fn refused(changes: &[LedgerEntryChange], keys: &[LedgerKey]) -> String {
    read(changes, keys).unwrap_err().to_string()
  }

  // with the contract that has it, and the code
  fn subjects() -> [(LedgerEntry, Subject); 2] {
    [
      (instance(wasm(8)), Subject::Contract(CONTRACT)),
      (code(), Subject::Code(CODE)),
    ]
  }

  #[test]
  fn a_life_goes_on_or_starts_again() {
    for (entry, subject) in subjects() {
      let keys = [entry.to_key()];
      let life = |until| life_of(&entry, until);
      let extended = |until| Some(LifeEvent::Extended { subject, until });
      let again = |until| Some(LifeEvent::Restored { subject, until });
      for (changes, wanted) in [
        (vec![state(life(150)), updated(life(200))], extended(200)),
        // the last ledger in which it lives is this one
        (vec![state(life(100)), updated(life(200))], extended(200)),
        (vec![state(life(150)), updated(life(150))], None),
        (vec![state(life(99)), updated(life(200))], again(200)),
        (vec![restored(life(200))], again(200)),
        (vec![restored(life(99)), updated(life(200))], again(200)),
        (
          vec![restored(entry.clone()), restored(life(200))],
          again(200),
        ),
        (
          vec![
            restored(entry.clone()),
            updated(entry.clone()),
            state(life(150)),
            updated(life(200)),
          ],
          again(200),
        ),
        (vec![state(entry.clone()), updated(entry.clone())], None),
        (Vec::new(), None),
      ] {
        assert_eq!(read(&changes, &keys).unwrap(), Vec::from_iter(wanted));
      }
    }
  }

  #[test]
  fn a_new_life_starts_with_its_entry() {
    let changes = [code(), instance(wasm(8))]
      .map(|entry| [created(life_of(&entry, 200)), created(entry)])
      .concat();
    let keys = [instance(wasm(8)).to_key(), code().to_key()];
    let uploaded = LifeEvent::Uploaded {
      code: CODE,
      until: 200,
    };
    let made = LifeEvent::Created {
      contract: CONTRACT,
      program: Program::Wasm(CODE),
      until: 200,
      deployer: None,
    };
    assert_eq!(read(&changes, &keys).unwrap(), [uploaded, made]);
  }

  #[test]
  fn another_code_is_a_change_also_beside_a_longer_life() {
    let subject = Subject::Contract(CONTRACT);
    let owner = ScAddress::Contract(ContractId(Hash([9; 32])));
    let reference = |tag: &str| {
      ContractExecutable::ExternalRef(ContractExecutableExternalRef {
        executable_owner: owner.clone(),
        tag: ScString(tag.try_into().unwrap()),
      })
    };
    let named = |tag: &str| Program::Reference {
      owner: Address::Contract([9; 32]),
      tag: tag.as_bytes().to_vec(),
    };
    let life = |until| life_of(&instance(wasm(1)), until);
    let longer = [state(life(150)), updated(life(200))];
    let again = [restored(life(200))];
    let extended = LifeEvent::Extended {
      subject,
      until: 200,
    };
    let lives_again = LifeEvent::Restored {
      subject,
      until: 200,
    };
    for (before, after, programs) in [
      (wasm(1), wasm(1), None),
      (
        wasm(1),
        wasm(2),
        Some([1, 2].map(|n| Program::Wasm([n; 32]))),
      ),
      (
        ContractExecutable::StellarAsset,
        reference("a"),
        Some([Program::Token, named("a")]),
      ),
      (reference("a"), reference("a"), None),
      (reference("a"), reference("b"), Some(["a", "b"].map(named))),
    ] {
      let changed = programs.map(|[before, program]| LifeEvent::Changed {
        contract: CONTRACT,
        program,
        before,
      });
      let [before, after] = [before, after].map(instance);
      let keys = [before.to_key()];
      let writes = [state(before.clone()), updated(after.clone())];
      let restores = [restored(before), updated(after)];
      for (entry, life, event) in [
        (&writes, [].as_slice(), None),
        (&writes, &longer, Some(&extended)),
        (&restores, &again, Some(&lives_again)),
      ] {
        let wanted: Vec<_> = changed.iter().chain(event).cloned().collect();
        let changes = [entry.as_slice(), life].concat();
        assert_eq!(read(&changes, &keys).unwrap(), wanted);
      }
    }
  }

  fn preimage(address: ScAddress, salt: u8) -> ContractIdPreimage {
    ContractIdPreimage::Address(ContractIdPreimageFromAddress {
      address,
      salt: Uint256([salt; 32]),
    })
  }

  fn invocation(
    function: SorobanAuthorizedFunction,
    nested: Vec<SorobanAuthorizedInvocation>,
  ) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
      function,
      sub_invocations: nested.try_into().unwrap(),
    }
  }

  fn operation(
    host_function: HostFunction,
    signed: Vec<SorobanAuthorizedInvocation>,
  ) -> OperationBody {
    let entries = signed.into_iter().map(|root| SorobanAuthorizationEntry {
      root_invocation: root,
      ..SorobanAuthorizationEntry::default()
    });
    OperationBody::InvokeHostFunction(InvokeHostFunctionOp {
      host_function,
      auth: Vec::from_iter(entries).try_into().unwrap(),
    })
  }

  #[test]
  fn a_deployer_is_named_by_the_operation_or_by_what_was_signed() {
    let account = AccountId(PublicKey::PublicKeyTypeEd25519(Uint256([3; 32])));
    let from_account = preimage(ScAddress::Account(account), 1);
    let from_contract = preimage(ScAddress::Contract(ContractId(Hash([4; 32]))), 1);
    let from_token = ContractIdPreimage::Asset(Asset::Native);

    let first = |contract_id_preimage| CreateContractArgs {
      contract_id_preimage,
      ..CreateContractArgs::default()
    };
    let second = |contract_id_preimage| CreateContractArgsV2 {
      contract_id_preimage,
      ..CreateContractArgsV2::default()
    };
    let call = || HostFunction::InvokeContract(InvokeContractArgs::default());
    let signed_call = |nested| {
      let function = SorobanAuthorizedFunction::ContractFn(InvokeContractArgs::default());
      invocation(function, nested)
    };
    let signed = |preimage: &ContractIdPreimage| {
      let function = SorobanAuthorizedFunction::CreateContractHostFn(first(preimage.clone()));
      invocation(function, Vec::new())
    };
    let signed_second = |preimage: &ContractIdPreimage| {
      let function = SorobanAuthorizedFunction::CreateContractV2HostFn(second(preimage.clone()));
      invocation(function, Vec::new())
    };

    for (made_from, deployer) in [
      (&from_account, Some(Address::Account([3; 32]))),
      (&from_contract, Some(Address::Contract([4; 32]))),
      (&from_token, None),
    ] {
      let contract = contract_of(Network::Mainnet, made_from.clone()).unwrap();
      let entry = instance_with(contract, wasm(8));
      let changes = [created(entry.clone()), created(life_of(&entry, 200))];
      let other = preimage(ScAddress::Contract(ContractId(Hash([4; 32]))), 2);
      for (body, deployer) in [
        (
          operation(
            HostFunction::CreateContract(first(made_from.clone())),
            vec![],
          ),
          deployer,
        ),
        (
          operation(
            HostFunction::CreateContractV2(second(made_from.clone())),
            vec![],
          ),
          deployer,
        ),
        (
          operation(call(), vec![signed(&other), signed(made_from)]),
          deployer,
        ),
        (
          operation(
            call(),
            vec![signed_call(vec![
              signed_call(vec![]),
              signed_second(made_from),
            ])],
          ),
          deployer,
        ),
        (
          operation(call(), vec![signed_call(vec![signed(&other)])]),
          None,
        ),
      ] {
        let events = read_with(&body, &changes, [&[], &[entry.to_key()]]).unwrap();
        let wanted = LifeEvent::Created {
          contract,
          program: Program::Wasm([8; 32]),
          until: 200,
          deployer,
        };
        assert_eq!(events, [wanted]);
      }
    }
  }

  #[test]
  fn events_come_in_the_order_of_their_places() {
    let contracts = [3, 1, 2].map(|number| instance_with([number; 32], wasm(8)));
    let code = code();
    let mut changes = Vec::new();
    for entry in contracts.iter().chain([&code]) {
      changes.push(state(life_of(entry, 150)));
      changes.push(updated(life_of(entry, 200)));
    }
    changes.push(state(contracts[0].clone()));
    changes.push(updated(instance_with([3; 32], wasm(9))));
    let mut keys = vec![code.to_key()];
    keys.extend(contracts.iter().map(LedgerEntry::to_key));
    let events = read(&changes, &keys).unwrap();
    let places: Vec<_> = events.iter().map(LifeEvent::place).collect();
    let contract = |number| Subject::Contract([number; 32]);
    assert_eq!(
      places,
      [
        (2, contract(3)),
        (4, contract(1)),
        (4, contract(2)),
        (4, contract(3)),
        (4, Subject::Code(CODE)),
      ]
    );
  }

  #[test]
  fn keys_and_lives_of_other_entries_say_nothing() {
    let entry = instance(wasm(8));
    let LedgerEntryData::ContractData(data) = &entry.data else {
      panic!("no contract data");
    };
    let key = |contract: &ScAddress, key: &ScVal, durability| {
      LedgerKey::ContractData(LedgerKeyContractData {
        contract: contract.clone(),
        key: key.clone(),
        durability,
      })
    };
    let nobody = ScAddress::Account(AccountId::default());
    let balance = LedgerEntryData::ContractData(ContractDataEntry {
      key: ScVal::U32(5),
      val: ScVal::U32(6),
      ..data.clone()
    });
    let balance = self::entry(balance);
    // the first ones look like the key of the instance
    let keys = [
      key(&data.contract, &data.key, ContractDataDurability::Temporary),
      key(&nobody, &data.key, ContractDataDurability::Persistent),
      balance.to_key(),
      entry.to_key(),
    ];
    let changes = [
      state(life_of(&entry, 150)),
      updated(life_of(&entry, 200)),
      created(balance.clone()),
      created(life_of(&balance, 300)),
      LedgerEntryChange::Removed(LedgerKey::Account(Default::default())),
    ];
    let subject = Subject::Contract(CONTRACT);
    let wanted = LifeEvent::Extended {
      subject,
      until: 200,
    };
    assert_eq!(read(&changes, &keys).unwrap(), [wanted]);
  }

  #[test]
  fn what_the_network_never_does_is_an_error() {
    for (entry, _) in subjects() {
      let keys = [entry.to_key()];
      let life = |until| life_of(&entry, until);
      for (changes, wanted) in [
        (vec![created(entry.clone())], "has no life"),
        (vec![restored(entry.clone())], "has no life"),
        (vec![created(life(200))], "has a new life"),
        (vec![state(life(200)), updated(life(150))], "lives shorter"),
        (vec![restored(life(99))], "is over already"),
        (vec![updated(life(200))], "without its state before"),
        (vec![updated(entry.clone())], "without its state before"),
        (vec![LedgerEntryChange::Removed(entry.to_key())], "removed"),
      ] {
        let error = refused(&changes, &keys);
        assert!(error.contains(wanted), "{error}");
      }
      let changes = [state(entry.clone()), updated(entry.clone())];
      let error = refused(&changes, &[]);
      assert!(error.contains("outside of the footprint"), "{error}");
    }
    let mut entry = instance(wasm(8));
    if let LedgerEntryData::ContractData(data) = &mut entry.data {
      data.val = ScVal::Void;
    }
    let error = refused(&[state(entry.clone())], &[entry.to_key()]);
    assert!(error.contains("instance of a contract is none"), "{error}");
  }
}
