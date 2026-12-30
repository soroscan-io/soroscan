// Writes entries of the ledger, as contracts leave them there.
import { StrKey } from "@stellar/stellar-sdk/base";
import * as xdr from "@stellar/stellar-sdk/xdr";

const { ScAddress, ScVal } = xdr;

// not left to the library, whose bytes are foreign to a simulated browser
export const bytesOf = (text: string) =>
  Uint8Array.from(text, (char) => char.charCodeAt(0));

export const symbol = (text: string) => ScVal.scvSymbol(bytesOf(text));
export const string = (text: string) => ScVal.scvString(bytesOf(text));

export const pair = (key: xdr.ScVal, val: xdr.ScVal) =>
  new xdr.ScMapEntry({ key, val });

export function i128(amount: bigint): xdr.ScVal {
  return ScVal.scvI128(
    new xdr.Int128Parts({ hi: amount >> 64n, lo: amount & ((1n << 64n) - 1n) }),
  );
}

export const contractAddress = (contract: string) =>
  ScAddress.scAddressTypeContract(
    new xdr.ContractId(StrKey.decodeContract(contract)),
  );
export const accountAddress = (account: string) =>
  ScAddress.scAddressTypeAccount(
    xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(account)),
  );

/** What a contract keeps under a key. */
export function kept(contract: string, key: xdr.ScVal, val: xdr.ScVal): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.fromXdr("AAAAAA==", "base64"),
      contract: contractAddress(contract),
      key,
      durability: xdr.ContractDataDurability.persistent,
      val,
    }),
  ).toXdr("base64");
}

/** The balance of a contract, which the contract of the token keeps. */
export function balance(token: string, holder: string, val: xdr.ScVal): string {
  const owner = ScVal.scvAddress(contractAddress(holder));
  return kept(token, ScVal.scvVec([symbol("Balance"), owner]), val);
}

/** The same in the contract that the network gives every asset. */
export function assetBalance(amount: bigint, isAuthorized = true): xdr.ScVal {
  return ScVal.scvMap([
    pair(symbol("amount"), i128(amount)),
    pair(symbol("authorized"), ScVal.scvBool(isAuthorized)),
    pair(symbol("clawback"), ScVal.scvBool(false)),
  ]);
}

export const ownCode = (
  hash: Uint8Array = new Uint8Array(32),
): xdr.ContractExecutable =>
  xdr.ContractExecutable.contractExecutableWasm(hash);

export const builtIn = (): xdr.ContractExecutable =>
  xdr.ContractExecutable.contractExecutableStellarAsset();

/** The code that another contract keeps under this tag. */
export const lentBy = (executableOwner: xdr.ScAddress, tag: string) =>
  xdr.ContractExecutable.contractExecutableExternalRef(
    new xdr.ContractExecutableExternalRef({
      executableOwner,
      tag: bytesOf(tag),
    }),
  );

/** Under which a contract keeps the hash of the code it lends. */
export const tagged = (tag: string) => ScVal.scvExecutableTag(bytesOf(tag));

/** A contract itself: which code it runs, and what it keeps beside that. */
export function instance(
  contract: string,
  executable: xdr.ContractExecutable,
  storage: xdr.ScMapEntry[] = [],
): string {
  return kept(
    contract,
    ScVal.scvLedgerKeyContractInstance(),
    ScVal.scvContractInstance(
      new xdr.ScContractInstance({ executable, storage }),
    ),
  );
}

/** Code that contracts can run, which the ledger keeps under its hash. */
export function code(hash: Uint8Array, wasm: Uint8Array): string {
  return xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: xdr.ContractCodeEntryExt.v0(),
      hash,
      code: wasm,
    }),
  ).toXdr("base64");
}

/** The key that a provider is asked for to get an entry. */
export function keyOf(dataXdr: string): string {
  const entry = xdr.LedgerEntryData.fromXdr(dataXdr, "base64");
  switch (entry.type) {
    case "contractData": {
      const { contract, key, durability } = entry.contractData;
      return xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({ contract, key, durability }),
      ).toXdr("base64");
    }
    case "contractCode":
      return xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({ hash: entry.contractCode.hash }),
      ).toXdr("base64");
    default:
      throw new TypeError(`nothing here asks for an entry of ${entry.type}`);
  }
}

/** What a provider answers to some keys when it has nothing but these entries. */
export function answerFrom(
  entries: string[],
  {
    latestLedger = 1000,
    liveUntilLedgerSeq = 2000,
    lastModifiedLedgerSeq = 900,
  } = {},
) {
  const byKey = new Map(entries.map((dataXdr) => [keyOf(dataXdr), dataXdr]));
  return (keys: string[]) => ({
    entries: keys
      .filter((key) => byKey.has(key))
      .map((key) => ({
        key,
        xdr: byKey.get(key)!,
        lastModifiedLedgerSeq,
        liveUntilLedgerSeq,
      }))
      .toReversed(), // nobody promises to keep their order
    latestLedger,
  });
}
