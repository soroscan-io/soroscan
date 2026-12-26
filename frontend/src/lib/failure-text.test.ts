import { expect, test } from "vitest";
import * as xdr from "@stellar/stellar-sdk/xdr";
import {
  hostErrorCode,
  hostReason,
  operationReason,
  protocolCode,
  transactionReason,
  wordsOf,
} from "./failure-text";
import type { HostError } from "./tx-failure";

const UNKNOWN = "The network refused this operation.";

/** Every name a result code enum of the protocol defines. */
function codesOf(resultCode: unknown): string[] {
  return Object.values(resultCode as object).flatMap((member: unknown) => {
    const value = member as { toJson?: () => unknown } | null;
    const name =
      typeof value === "object" && typeof value?.toJson === "function"
        ? value.toJson()
        : undefined;
    return typeof name === "string" ? [name] : [];
  });
}

test("every refusal the protocol defines for an operation has a reason", () => {
  const unexplained: string[] = [];
  let checked = 0;
  for (const [name, resultCode] of Object.entries(xdr)) {
    const owner = /^(\w+)ResultCode$/.exec(name)?.[1];
    if (owner === undefined || owner === "Transaction") {
      continue;
    }
    const type =
      owner === "Operation"
        ? undefined
        : owner.replace(/\B[A-Z]/g, "_$&").toLowerCase();
    for (const code of codesOf(resultCode)) {
      if (code === "success" || code === "op_inner") {
        continue;
      }
      checked++;
      if (operationReason({ index: 0, type, code }) === UNKNOWN) {
        unexplained.push(`${type}:${code}`);
      }
    }
  }
  expect(unexplained).toEqual([]);
  expect(checked).toBeGreaterThan(130);
});

test("every outcome the protocol defines for a transaction has a reason", () => {
  const codes = codesOf(xdr.TransactionResultCode).filter(
    (code) => !/success$|^tx_fee_bump_inner_failed$/.test(code),
  );
  expect(codes.length).toBeGreaterThan(15);
  for (const code of codes) {
    expect(transactionReason({ code, operations: [] }), code).not.toBe(
      "The network refused this transaction.",
    );
  }
});

test("a code the site does not know yet still gets a sentence", () => {
  const code = "added_by_a_later_protocol";
  expect(operationReason({ index: 0, type: "payment", code })).toBe(UNKNOWN);
  expect(transactionReason({ code, operations: [] })).toMatch(/refused/);
});

test("the same code reads differently where it means something else", () => {
  const reasonOf = (type: string) =>
    operationReason({ index: 0, type, code: "no_trust" });
  expect(reasonOf("payment")).toMatch(/^The recipient/);
  expect(reasonOf("create_claimable_balance")).toMatch(/^The sender/);
});

test("result codes are spelled as the protocol spells them", () => {
  expect(protocolCode("payment", "underfunded")).toBe("PAYMENT_UNDERFUNDED");
  expect(protocolCode("create_passive_sell_offer", "cross_self")).toBe(
    "MANAGE_SELL_OFFER_CROSS_SELF",
  );
  expect(protocolCode(undefined, "op_no_account")).toBe("opNO_ACCOUNT");
  expect(protocolCode(undefined, "tx_bad_seq")).toBe("txBAD_SEQ");
});

test("host errors get their own words, down to an unknown one", () => {
  const error = (type: string, code: string, message = ""): HostError => ({
    type,
    code,
    message,
    args: [],
  });
  const reused = error(
    "auth",
    "existing_value",
    "nonce already exists for address",
  );
  expect(hostReason(reused)).toMatch(/second time/);
  expect(hostReason(error("auth", "invalid_input"))).toMatch(/approval/);
  expect(hostReason(error("storage", "exceeded_limit"))).toMatch(/in advance/);
  expect(hostReason(error("object", "index_bounds"))).not.toBe("");

  expect(hostErrorCode(error("contract", "2006"))).toBe(
    "Error(Contract, #2006)",
  );
  expect(hostErrorCode(error("wasm_vm", "invalid_action"))).toBe(
    "Error(WasmVm, InvalidAction)",
  );
});

test("an error name reads as words", () => {
  expect(wordsOf("OutMinNotSatisfied")).toBe("Out min not satisfied");
  expect(wordsOf("ERR_LOW_FUNDS")).toBe("Err low funds");
});
