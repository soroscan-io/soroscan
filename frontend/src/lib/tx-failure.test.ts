import { expect, test } from "vitest";
import { StrKey } from "@stellar/stellar-sdk/base";
import {
  ContractEvent,
  ContractEventBody,
  ContractEventType,
  ContractEventV0,
  ContractId,
  DiagnosticEvent,
  ExtensionPoint,
  ScError,
  ScErrorCode,
  ScVal,
  TransactionMeta,
  TransactionMetaV4,
} from "@stellar/stellar-sdk/xdr";
import { decodeHostError, decodeTxFailure } from "./tx-failure";

// results of mainnet transactions
const UNDER_DESTMIN = "AAAAAAAAAGT/////AAAAAQAAAAAAAAAN////9AAAAAA=";
const FEE_BUMP_UNDER_DESTMIN =
  "AAAAAAAAAMj////zkWmGTXt/7ZqcK4zZVvNx3sG6rLsqQm43SjnwHwrKuKAAAAAAAAAAAP////8AAAABAAAAAAAAAA3////0AAAAAAAAAAA=";
const FIRST_OF_TWO_REFUSED =
  "AAAAAAAAAMj/////AAAAAgAAAAAAAAAM////+AAAAAAAAAADAAAAAAAAAAAAAAABAAAAAHTLZ0SsiVRSCDkqevK2eHK4Ja8lY0f7aMhrRZ3yTfYqAAAAAG+UJ+kAAAABVVNEWgAAAAAVNbxczXf5SEicOol0EOWeXgi8rlMHvBF0jXZhwJl7TwAAAAFCVENaAAAAACftm8VDVAJLnP7znM9ywmtEXVgNShhiByZL4hN1x0BgAAAAAAKXUXx///t5ABAOuwAAAAAAAAAAAAAAAA==";
// txFAILED whose only operation is opNO_ACCOUNT, from the Stellar docs
const NO_SOURCE_ACCOUNT = "AAAAAAAAAGT/////AAAAAf////4AAAAA";
const BAD_SEQUENCE = "AAAAAAAAAAD////7AAAAAA==";
const PAYMENT_SUCCESS = "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=";

test("names the refused operation and its code", async () => {
  expect(await decodeTxFailure(UNDER_DESTMIN)).toEqual({
    code: "tx_failed",
    operations: [
      { index: 0, type: "path_payment_strict_send", code: "under_destmin" },
    ],
  });
});

test("reads through a fee bump to the transaction inside it", async () => {
  expect(await decodeTxFailure(FEE_BUMP_UNDER_DESTMIN)).toEqual(
    await decodeTxFailure(UNDER_DESTMIN),
  );
});

test("lists only the operations that were refused", async () => {
  const failure = await decodeTxFailure(FIRST_OF_TWO_REFUSED);
  expect(failure?.operations).toEqual([
    { index: 0, type: "manage_buy_offer", code: "cross_self" },
  ]);
});

test("keeps a refusal that came before the operation's own checks", async () => {
  const failure = await decodeTxFailure(NO_SOURCE_ACCOUNT);
  expect(failure?.operations).toEqual([{ index: 0, code: "op_no_account" }]);
});

test("a transaction refused as a whole names no operation", async () => {
  expect(await decodeTxFailure(BAD_SEQUENCE)).toEqual({
    code: "tx_bad_seq",
    operations: [],
  });
});

test("a success and an unreadable result are no failure", async () => {
  expect(await decodeTxFailure(PAYMENT_SUCCESS)).toBeUndefined();
  expect(await decodeTxFailure("not xdr")).toBeUndefined();
});

const INNER = new Uint8Array(32).fill(1);
const OUTER = new Uint8Array(32).fill(2);

function bytes(value: string): Uint8Array {
  return Uint8Array.from(value, (char) => char.charCodeAt(0));
}

function text(value: string): ScVal {
  return ScVal.scvString(bytes(value));
}

function errorEvent(
  contract: Uint8Array | null,
  error: ScError,
  data: ScVal,
  type: ContractEventType = ContractEventType.diagnostic,
): DiagnosticEvent {
  return new DiagnosticEvent({
    inSuccessfulContractCall: false,
    event: new ContractEvent({
      ext: ExtensionPoint.v0(),
      contractId: contract === null ? null : new ContractId(contract),
      type,
      body: ContractEventBody.v0(
        new ContractEventV0({
          topics: [ScVal.scvSymbol(bytes("error")), ScVal.scvError(error)],
          data,
        }),
      ),
    }),
  });
}

function metaOf(diagnosticEvents: DiagnosticEvent[]): string {
  return TransactionMeta.v4(
    new TransactionMetaV4({
      ext: ExtensionPoint.v0(),
      txChangesBefore: [],
      operations: [],
      txChangesAfter: [],
      sorobanMeta: null,
      events: [],
      diagnosticEvents,
    }),
  ).toXdr("base64");
}

function raised(contract: Uint8Array, code: number): DiagnosticEvent[] {
  const error = ScError.sceContract(code);
  return [
    errorEvent(
      contract,
      error,
      ScVal.scvVec([text("failing with contract error"), ScVal.scvU32(code)]),
    ),
    errorEvent(
      contract,
      error,
      text("escalating error to VM trap from failed host function call: fail"),
    ),
  ];
}

test("follows an error through its callers to the contract that raised it", async () => {
  const error = await decodeHostError(
    metaOf([
      ...raised(INNER, 10),
      errorEvent(
        OUTER,
        ScError.sceContract(10),
        ScVal.scvVec([text("contract call failed"), text("transfer")]),
      ),
      errorEvent(
        OUTER,
        ScError.sceContract(10),
        text(
          "escalating error to VM trap from failed host function call: call",
        ),
      ),
      errorEvent(null, ScError.sceContract(10), ScVal.scvVoid()),
    ]),
  );
  expect(error).toMatchObject({
    contract: StrKey.encodeContract(INNER),
    type: "contract",
    code: "10",
  });
});

test("an error a contract caught is not what ended the call", async () => {
  const caught = [
    ...raised(INNER, 9),
    errorEvent(
      OUTER,
      ScError.sceContract(9),
      ScVal.scvVec([text("contract try_call failed"), text("harvest")]),
    ),
  ];
  expect(
    await decodeHostError(metaOf([...caught, ...raised(OUTER, 2)])),
  ).toMatchObject({ contract: StrKey.encodeContract(OUTER), code: "2" });

  const overBudget = errorEvent(
    null,
    ScError.sceBudget(ScErrorCode.scecExceededLimit),
    ScVal.scvVec([
      text("operation byte-write resources exceeds amount specified"),
      ScVal.scvU64(1472n),
      ScVal.scvU64(862n),
    ]),
  );
  expect(await decodeHostError(metaOf([...caught, overBudget]))).toEqual({
    contract: undefined,
    type: "budget",
    code: "exceeded_limit",
    message: "operation byte-write resources exceeds amount specified",
    args: [
      { kind: "text", type: "u64", text: "1472" },
      { kind: "text", type: "u64", text: "862" },
    ],
  });
});

test("a contract cannot plant an error through an event of its own", async () => {
  const planted = errorEvent(
    OUTER,
    ScError.sceContract(1),
    text("your wallet is locked"),
    ContractEventType.contract,
  );
  expect(await decodeHostError(metaOf([planted]))).toBeUndefined();
  expect(
    await decodeHostError(metaOf([...raised(INNER, 7), planted])),
  ).toMatchObject({ code: "7" });
});

test("a meta without error events gives none", async () => {
  expect(await decodeHostError(metaOf([]))).toBeUndefined();
  expect(await decodeHostError("not xdr")).toBeUndefined();
});
