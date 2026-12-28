import { expect, test } from "vitest";
import type { PostQuantumLists } from "@/lib/indexer/client";
import {
  latestOfEach,
  matching,
  readChoices,
  writeChoices,
} from "./post-quantum";

const USE: PostQuantumLists = {
  accounts: [
    {
      account: "CAAA",
      kinds: ["ml_dsa_44"],
      signatures: 1,
      lastSignedAt: "2026-12-24T18:13:59Z",
    },
  ],
  signatures: [
    {
      txHash: "12cd",
      closedAt: "2026-12-24T18:13:59Z",
      account: "CAAA",
      contract: "CCCC",
      functionName: "rotate_key",
      kind: "ml_dsa_44",
    },
  ],
  contracts: [
    {
      contract: "CAAA",
      program: "f71b",
      kinds: ["ml_dsa_44"],
      since: "2026-12-01T00:00:00Z",
    },
    {
      contract: "CBBB",
      program: "09ab",
      kinds: ["ml_dsa_65", "ml_dsa_87"],
      since: "2026-12-01T00:00:00Z",
    },
  ],
};
const NAMES = new Map([
  ["CBBB", { name: "Safe Wallet", kind: "contract", source: "" }],
]);

function found(text: string, kinds: string[] = []) {
  const params = new URLSearchParams({ q: text });
  kinds.forEach((kind) => params.append("kind", kind));
  const left = matching(USE, readChoices(params), NAMES);
  return [
    left.accounts.map(({ account }) => account),
    left.signatures.map(({ txHash }) => txHash),
    left.contracts.map(({ contract }) => contract),
  ];
}

test("finds by address, name, code, function and transaction", () => {
  expect(found("")).toEqual([["CAAA"], ["12cd"], ["CAAA", "CBBB"]]);
  expect(found("caaa")).toEqual([["CAAA"], ["12cd"], ["CAAA"]]);
  expect(found("wallet safe")).toEqual([[], [], ["CBBB"]]);
  expect(found("09ab")).toEqual([[], [], ["CBBB"]]);
  expect(found("rotate")).toEqual([[], ["12cd"], []]);
  expect(found("cccc")).toEqual([[], ["12cd"], []]);
  expect(found("12cd")).toEqual([[], ["12cd"], []]);
  expect(found("caaa wallet")).toEqual([[], [], []]);
});

test("keeps those with any of the chosen kinds", () => {
  expect(found("", ["ml_dsa_87"])).toEqual([[], [], ["CBBB"]]);
  const all = [["CAAA"], ["12cd"], ["CAAA", "CBBB"]];
  expect(found("", ["ml_dsa_44", "ml_dsa_65"])).toEqual(all);
  // a mistyped one counts as not chosen
  expect(found("", ["ed25519"])).toEqual(all);
});

test("the address keeps the choices, and other parameters", () => {
  const params = new URLSearchParams("tab=signatures&q=old&kind=ml_dsa_44");
  expect(
    writeChoices(params, { text: " key ", kinds: ["ml_dsa_65"] }).toString(),
  ).toBe("tab=signatures&q=key&kind=ml_dsa_65");
  expect(writeChoices(params, { text: "", kinds: [] }).toString()).toBe(
    "tab=signatures",
  );
});

test("takes the newest signature of each account", () => {
  const [one] = USE.signatures;
  const made = [
    { ...one, txHash: "3" },
    { ...one, txHash: "2", account: "CBBB" },
    { ...one, txHash: "1" },
  ];
  expect(latestOfEach(made).map(({ txHash }) => txHash)).toEqual(["3", "2"]);
  expect(latestOfEach([])).toEqual([]);
});
