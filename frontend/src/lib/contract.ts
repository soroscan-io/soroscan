import { StrKey } from "@stellar/stellar-sdk/base";
import type {
  ContractExecutableExternalRef,
  ScSpecFunctionV0,
  ScSpecTypeDef,
  ScSpecUdtErrorEnumV0,
  ScVal,
} from "@stellar/stellar-sdk/xdr";
import { sanitizeChainText } from "@/lib/format";
import { decodeScVal, type ScDisplay } from "@/lib/scval";
import type { AssetRef } from "@/lib/horizon/client";
import { hexOf } from "@/lib/hex";

type Xdr = typeof import("@stellar/stellar-sdk/xdr");

/** The ledger key of something that a contract keeps for as long as it is paid for. */
export function contractDataKey(
  xdr: Xdr,
  contractId: string,
  key: ScVal,
): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: xdr.ScAddress.scAddressTypeContract(
        new xdr.ContractId(StrKey.decodeContract(contractId)),
      ),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXdr("base64");
}

/** The ledger key for a contract's own instance entry: its executable and instance storage. */
export async function contractInstanceKey(contractId: string): Promise<string> {
  const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
  return contractDataKey(
    xdr,
    contractId,
    xdr.ScVal.scvLedgerKeyContractInstance(),
  );
}

/** The ledger key for the wasm code stored under a hash, shared by every contract deployed from it. */
export async function contractCodeKey(wasmHashHex: string): Promise<string> {
  const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
  const bytes = new Uint8Array(wasmHashHex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(wasmHashHex.slice(index * 2, index * 2 + 2), 16);
  }
  return xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: bytes }),
  ).toXdr("base64");
}

export type ContractExecutable =
  | {
      kind: "wasm";
      wasmHash: string;
      /** the contract that keeps the code for others, and can change it */
      lender?: string;
    }
  | { kind: "stellarAsset" };

/** Code that another contract keeps, under a key that leads to its hash. */
export interface BorrowedCode {
  kind: "borrowed";
  lender: string;
  key: string;
}

export interface ContractInstance {
  executable: ContractExecutable;
  /** the instance's own key/value storage; a contract's other storage
   * entries live under keys this cannot enumerate without already
   * knowing them */
  storage: Array<{ key: ScDisplay; value: ScDisplay }>;
}

/** An instance as its entry has it, which can leave the code to another one. */
export type InstanceEntry = Pick<ContractInstance, "storage"> & {
  executable: ContractExecutable | BorrowedCode;
};

const MAX_STORAGE_ENTRIES = 200; // a screenful many times over, bounds hostile instances

function borrowedCode(
  xdr: Xdr,
  { executableOwner: owner, tag }: ContractExecutableExternalRef,
): BorrowedCode {
  if (owner.type !== "scAddressTypeContract") {
    throw new TypeError("only a contract can keep code for others");
  }
  const lender = StrKey.encodeContract(owner.contractId.toBytes());
  return {
    kind: "borrowed",
    lender,
    key: contractDataKey(xdr, lender, xdr.ScVal.scvExecutableTag(tag)),
  };
}

/**
 * Decodes a contract's instance entry from the raw ledger-entry XDR
 * `getLedgerEntries` returns. Chain data is untrusted input, so a
 * malformed entry yields undefined rather than throwing.
 */
export async function decodeContractInstance(
  dataXdr: string,
): Promise<InstanceEntry | undefined> {
  try {
    const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
    const entry = xdr.LedgerEntryData.fromXdr(dataXdr, "base64");
    if (entry.type !== "contractData") {
      return undefined;
    }
    const val = entry.contractData.val;
    if (val.type !== "scvContractInstance") {
      return undefined;
    }
    const instance = val.instance;
    let executable: InstanceEntry["executable"];
    switch (instance.executable.type) {
      case "contractExecutableWasm":
        executable = {
          kind: "wasm",
          wasmHash: hexOf(instance.executable.wasmHash.toBytes()),
        };
        break;
      case "contractExecutableStellarAsset":
        executable = { kind: "stellarAsset" };
        break;
      case "contractExecutableExternalRef":
        executable = borrowedCode(xdr, instance.executable.externalRef);
        break;
    }
    const storage = (instance.storage ?? [])
      .slice(0, MAX_STORAGE_ENTRIES)
      .map((mapEntry) => ({
        key: decodeScVal(mapEntry.key.toXdr("base64")),
        value: decodeScVal(mapEntry.val.toXdr("base64")),
      }))
      .filter(
        (row): row is { key: ScDisplay; value: ScDisplay } =>
          row.key !== undefined && row.value !== undefined,
      );
    return { executable, storage };
  } catch {
    return undefined;
  }
}

/**
 * The word that something is kept under, in small letters: authors write it
 * alone, as the only thing in a list, or as the name of a role.
 */
export function keyWord(key: ScDisplay): string | undefined {
  switch (key.kind) {
    case "text":
      return key.text.toLowerCase();
    case "vec":
      return key.items.length === 1 ? keyWord(key.items[0]) : undefined;
    case "map": {
      const [entry, ...others] = key.entries;
      return entry && others.length === 0 && keyWord(entry.key) === "role"
        ? keyWord(entry.value)
        : undefined;
    }
    default:
      return undefined;
  }
}

const HASH_BYTES = 32;

/** The hash of the code that a contract keeps for others. */
export async function decodeLentCode(
  dataXdr: string,
): Promise<string | undefined> {
  try {
    const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
    const entry = xdr.LedgerEntryData.fromXdr(dataXdr, "base64");
    if (
      entry.type !== "contractData" ||
      entry.contractData.val.type !== "scvBytes"
    ) {
      return undefined;
    }
    const bytes = entry.contractData.val.bytes.toBytes();
    return bytes.length === HASH_BYTES ? hexOf(bytes) : undefined;
  } catch {
    return undefined;
  }
}

/** Who can make more of the asset that a contract of the built-in kind stands for. */
export function adminOf({
  executable,
  storage,
}: InstanceEntry): string | undefined {
  if (executable.kind !== "stellarAsset") {
    return undefined;
  }
  const admin = storage.find(
    ({ key }) =>
      key.kind === "vec" &&
      key.items[0]?.kind === "text" &&
      key.items[0].text === "Admin",
  )?.value;
  return admin?.kind === "address" ? admin.address : undefined;
}

/** The asset a contract of the built-in kind stands for. */
export function tokenOf({
  executable,
  storage,
}: InstanceEntry): AssetRef | undefined {
  // anyone can store the same words in a contract with code of its own
  if (executable.kind !== "stellarAsset") {
    return undefined;
  }
  const entriesOf = (value?: ScDisplay) =>
    value?.kind === "map" ? value.entries : [];
  const valueOf = (
    entries: Array<{ key: ScDisplay; value: ScDisplay }>,
    name: string,
  ) =>
    entries.find(({ key }) => key.kind === "text" && key.text === name)?.value;
  const named = valueOf(entriesOf(valueOf(storage, "METADATA")), "name");
  if (named?.kind !== "text") {
    return undefined;
  }
  const [code, issuer] = named.text.split(":");
  return code === "native" ? { code: "XLM" } : { code, issuer };
}

export interface ContractCode {
  hash: string;
  wasmBytes: Uint8Array;
}

export async function decodeContractCode(
  dataXdr: string,
): Promise<ContractCode | undefined> {
  try {
    const xdr: Xdr = await import("@stellar/stellar-sdk/xdr");
    const entry = xdr.LedgerEntryData.fromXdr(dataXdr, "base64");
    if (entry.type !== "contractCode") {
      return undefined;
    }
    return {
      hash: hexOf(entry.contractCode.hash.toBytes()),
      wasmBytes: entry.contractCode.code,
    };
  } catch {
    return undefined;
  }
}

const MAX_SPEC_DEPTH = 8; // deeper than any real interface; bounds hostile recursion

// a spec type is a small recursive tree (Vec<T>, Option<T>, Map<K,V>...);
// this reads as the same kind of type signature a user would write by hand
function specTypeLabel(type: ScSpecTypeDef, depth: number): string {
  if (depth > MAX_SPEC_DEPTH) {
    return "...";
  }
  switch (type.type) {
    case "scSpecTypeVal":
      return "Val";
    case "scSpecTypeBool":
      return "bool";
    case "scSpecTypeVoid":
      return "void";
    case "scSpecTypeError":
      return "Error";
    case "scSpecTypeU32":
      return "u32";
    case "scSpecTypeI32":
      return "i32";
    case "scSpecTypeU64":
      return "u64";
    case "scSpecTypeI64":
      return "i64";
    case "scSpecTypeTimepoint":
      return "Timepoint";
    case "scSpecTypeDuration":
      return "Duration";
    case "scSpecTypeU128":
      return "u128";
    case "scSpecTypeI128":
      return "i128";
    case "scSpecTypeU256":
      return "u256";
    case "scSpecTypeI256":
      return "i256";
    case "scSpecTypeBytes":
      return "Bytes";
    case "scSpecTypeString":
      return "String";
    case "scSpecTypeSymbol":
      return "Symbol";
    case "scSpecTypeAddress":
      return "Address";
    case "scSpecTypeMuxedAddress":
      return "MuxedAddress";
    case "scSpecTypeOption":
      return `Option<${specTypeLabel(type.option.valueType, depth + 1)}>`;
    case "scSpecTypeResult":
      return `Result<${specTypeLabel(type.result.okType, depth + 1)}, ${specTypeLabel(type.result.errorType, depth + 1)}>`;
    case "scSpecTypeVec":
      return `Vec<${specTypeLabel(type.vec.elementType, depth + 1)}>`;
    case "scSpecTypeMap":
      return `Map<${specTypeLabel(type.map.keyType, depth + 1)}, ${specTypeLabel(type.map.valueType, depth + 1)}>`;
    case "scSpecTypeTuple":
      return `(${type.tuple.valueTypes.map((item) => specTypeLabel(item, depth + 1)).join(", ")})`;
    case "scSpecTypeBytesN":
      return `BytesN<${type.bytesN.n}>`;
    case "scSpecTypeUdt":
      return sanitizeChainText(type.udt.name.toString());
    default:
      return "unknown";
  }
}

export interface ContractFunctionArg {
  name: string;
  type: string;
}

export interface ContractFunctionSpec {
  name: string;
  /** the function's own rustdoc comment, empty when it has none */
  doc: string;
  inputs: ContractFunctionArg[];
  outputs: string[];
}

function functionOf(spec: ScSpecFunctionV0): ContractFunctionSpec {
  return {
    name: sanitizeChainText(spec.name.toString()),
    doc: sanitizeChainText(spec.doc.toString()),
    inputs: spec.inputs.map((input) => ({
      name: sanitizeChainText(input.name.toString()),
      type: specTypeLabel(input.type, 0),
    })),
    outputs: spec.outputs.map((output) => specTypeLabel(output, 0)),
  };
}

export interface ContractErrorCase {
  name: string;
  value: number;
  doc: string;
}

export interface ContractErrorEnum {
  name: string;
  doc: string;
  cases: ContractErrorCase[];
}

function errorEnumOf(entry: ScSpecUdtErrorEnumV0): ContractErrorEnum {
  return {
    name: sanitizeChainText(entry.name.toString()),
    doc: sanitizeChainText(entry.doc.toString()),
    cases: entry.cases.map((errorCase) => ({
      name: sanitizeChainText(errorCase.name.toString()),
      value: errorCase.value,
      doc: sanitizeChainText(errorCase.doc.toString()),
    })),
  };
}

export interface ContractInterfaceInfo {
  functions: ContractFunctionSpec[];
  errors: ContractErrorEnum[];
}

const MAX_FUNCTIONS = 200; // a screenful many times over, bounds hostile specs
const MAX_ERROR_ENUMS = 50;

/**
 * The functions a contract exposes and the errors it can raise, read from
 * the `contractspecv0` custom section the SDK's own parser finds in the
 * wasm. Undefined for wasm with no spec section, or wasm too malformed to
 * parse -- untrusted input, so this never throws.
 */
export async function contractInterface(
  wasmBytes: Uint8Array,
): Promise<ContractInterfaceInfo | undefined> {
  try {
    const { Spec } = await import("@stellar/stellar-sdk/contract");
    const parsed = Spec.fromWasm(wasmBytes);
    const functions = parsed.funcs().slice(0, MAX_FUNCTIONS).map(functionOf);
    const errors = parsed.entries
      .filter((entry) => entry.type === "scSpecEntryUdtErrorEnumV0")
      .slice(0, MAX_ERROR_ENUMS)
      .map((entry) => errorEnumOf(entry.udtErrorEnumV0));
    return { functions, errors };
  } catch {
    return undefined;
  }
}
