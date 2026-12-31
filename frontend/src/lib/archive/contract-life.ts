import { hash, StrKey } from "@stellar/stellar-sdk/base";
import {
  HashIdPreimage,
  HashIdPreimageContractId,
  LedgerKey,
  LedgerKeyContractData,
  type ContractDataEntry,
  type ContractIdPreimage,
  type HostFunction,
  type LedgerEntryChange,
  type LedgerEntryData,
  type OperationBody,
  type SorobanAuthorizedFunction,
  type SorobanAuthorizedInvocation,
} from "@stellar/stellar-sdk/xdr";
import {
  NETWORK_ID,
  operationsOf,
  type AppliedTransaction,
} from "@/lib/archive/applied";
import { entryChanges } from "@/lib/archive/entry-changes";
import { addressText, deployerIn } from "@/lib/archive/operations";
import { hexOf } from "@/lib/hex";
import type { LifeEvent } from "@/lib/indexer/client";

/** What a ledger did to a contract itself. */
export interface LedgerLife {
  /** the newest first; who only paid to keep it is not among them */
  events: LifeEvent[];
  /** the ledger that wrote the contract before, if this one wrote it too */
  writtenBefore?: number;
}

/** The entry that is the contract itself, among all that it can keep. */
function contractIn(
  data: LedgerEntryData | undefined,
  contractId: string,
): ContractDataEntry | undefined {
  if (
    data?.type !== "contractData" ||
    data.contractData.key.type !== "scvLedgerKeyContractInstance"
  ) {
    return undefined;
  }
  const { contract } = data.contractData;
  return contract.type === "scAddressTypeContract" &&
    StrKey.encodeContract(contract.contractId.toBytes()) === contractId
    ? data.contractData
    : undefined;
}

/** What a contract runs, written the way the index does it. */
function codeOf(contract: ContractDataEntry | undefined): string | undefined {
  if (contract?.val.type !== "scvContractInstance") {
    return undefined;
  }
  const { executable } = contract.val.instance;
  switch (executable.type) {
    case "contractExecutableWasm":
      return hexOf(executable.wasmHash.toBytes());
    case "contractExecutableStellarAsset":
      return "token";
    case "contractExecutableExternalRef": {
      const { executableOwner, tag } = executable.externalRef;
      return `${addressText(executableOwner)}:${String(tag)}`;
    }
  }
}

/** For how long a new contract is kept, which has an entry of its own. */
function keptUntil(
  { contract, key, durability }: ContractDataEntry,
  changes: LedgerEntryChange[],
): number | undefined {
  const own = LedgerKey.contractData(
    new LedgerKeyContractData({ contract, key, durability }),
  );
  const keyHash = hexOf(hash(own.toXdr()));
  for (const { after } of entryChanges(changes)) {
    if (after?.type === "ttl" && hexOf(after.ttl.keyHash.value) === keyHash) {
      return after.ttl.liveUntilLedgerSeq;
    }
  }
  return undefined;
}

/** Through what somebody did it. */
function wayOf(
  body: OperationBody,
): Pick<LifeEvent, "called" | "functionName"> {
  if (body.type !== "invokeHostFunction") {
    return {};
  }
  const call = body.invokeHostFunctionOp.hostFunction;
  if (call.type !== "hostFunctionTypeInvokeContract") {
    return {};
  }
  const { contractAddress, functionName } = call.invokeContract;
  return {
    called: addressText(contractAddress),
    functionName: String(functionName),
  };
}

/** What the address of a contract is made from, if this makes one. */
function preimagesIn(
  call: HostFunction | SorobanAuthorizedFunction,
): ContractIdPreimage[] {
  switch (call.type) {
    case "hostFunctionTypeCreateContract":
      return [call.createContract.contractIdPreimage];
    case "hostFunctionTypeCreateContractV2":
      return [call.createContractV2.contractIdPreimage];
    case "sorobanAuthorizedFunctionTypeCreateContractHostFn":
      return [call.createContractHostFn.contractIdPreimage];
    case "sorobanAuthorizedFunctionTypeCreateContractV2HostFn":
      return [call.createContractV2HostFn.contractIdPreimage];
    case "hostFunctionTypeInvokeContract":
    case "hostFunctionTypeUploadContractWasm":
    case "sorobanAuthorizedFunctionTypeContractFn":
      return [];
  }
}

/** The same for all that somebody signed at once. */
function signedPreimages({
  function: call,
  subInvocations,
}: SorobanAuthorizedInvocation): ContractIdPreimage[] {
  return [...preimagesIn(call), ...subInvocations.flatMap(signedPreimages)];
}

function contractFrom(contractIdPreimage: ContractIdPreimage): string {
  const preimage = HashIdPreimage.envelopeTypeContractId(
    new HashIdPreimageContractId({ networkId: NETWORK_ID, contractIdPreimage }),
  );
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

/**
 * Whose address that of a new contract is made from. Who sent the transaction
 * can have passed on what somebody else signed, and one transaction can make
 * more than one contract.
 */
function deployerOf(
  body: OperationBody,
  contractId: string,
): string | undefined {
  if (body.type !== "invokeHostFunction") {
    return undefined;
  }
  const { hostFunction, auth } = body.invokeHostFunctionOp;
  const own = [
    ...preimagesIn(hostFunction),
    ...auth.flatMap(({ rootInvocation }) => signedPreimages(rootInvocation)),
  ].find((preimage) => contractFrom(preimage) === contractId);
  return own && deployerIn(own);
}

/** Finds out whether a ledger made a contract or gave it other code. */
export function lifeIn(
  transactions: AppliedTransaction[],
  contractId: string,
): LedgerLife {
  const events: LifeEvent[] = [];
  let writtenBefore: number | undefined;
  for (const transaction of transactions) {
    const { ledger, closedAt, hash: txHash } = transaction;
    for (const { source, body, outcome } of operationsOf(transaction)) {
      const changes = outcome?.trail?.changes ?? [];
      const states = changes
        .filter((change) => change.type === "ledgerEntryState")
        .map(({ state }) => state);
      writtenBefore ??= states.find(({ data }) =>
        contractIn(data, contractId),
      )?.lastModifiedLedgerSeq;
      for (const change of entryChanges(changes)) {
        const contract = contractIn(change.after, contractId);
        const before = codeOf(contractIn(change.before, contractId));
        const code = codeOf(contract);
        if (contract !== undefined && code !== before) {
          const isNew = before === undefined;
          events.unshift({
            what: isNew ? "created" : "changed",
            ledger,
            closedAt,
            txHash,
            source,
            ...wayOf(body),
            deployer: isNew ? deployerOf(body, contractId) : undefined,
            code,
            until: isNew ? keptUntil(contract, changes) : undefined,
          });
        }
      }
    }
  }
  return { events, writtenBefore };
}
