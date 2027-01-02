import { expect, test } from "vitest";
import type { ContractInterfaceInfo, InstanceEntry } from "./contract";
import { questionIn, stateFrom, stateOf } from "./contract-state";
import type { ScDisplay } from "./scval";

const text = (type: string, value: string): ScDisplay => ({
  kind: "text",
  type,
  text: value,
});
const word = (name: string) => text("symbol", name);
const named = (name: string): ScDisplay => ({
  kind: "vec",
  type: "vec",
  items: [word(name)],
});
const on = text("bool", "true");
const off = text("bool", "false");

const V1 = "baf978f10efdbcd85747868bef8832845ea6809f7643b67a4ac0cd669327fc2c";
const V2 = "a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e";
const RUNNER = "CDGQFAOSQXRZEEVAXL4CIWNJZJINYOHYRGFRUCWSNIMW2LBOVLUC3CPK";

const contract = (
  storage: [ScDisplay, ScDisplay][],
  wasmHash = "00".repeat(32),
): InstanceEntry => ({
  executable: { kind: "wasm", wasmHash },
  storage: storage.map(([key, value]) => ({ key, value })),
});
const pool = (status: ScDisplay, wasmHash = V2) =>
  contract(
    [
      [word("Admin"), { kind: "address", type: "address", address: RUNNER }],
      [
        word("Config"),
        {
          kind: "map",
          type: "map",
          entries: [
            { key: word("bstop_rate"), value: text("u32", "2000000") },
            { key: word("status"), value: status },
          ],
        },
      ],
    ],
    wasmHash,
  );

test.each([
  ["0", undefined],
  ["1", undefined],
  ["2", "No new loans"],
  ["3", "No new loans"],
  ["4", "No new loans or deposits"],
  ["5", "No new loans or deposits"],
  ["6", "Not open yet"],
])("a lending pool with the status %s", (status, stopped) => {
  for (const code of [V1, V2]) {
    const state = stateOf(pool(text("u32", status), code));
    expect(state?.stopped).toBe(stopped);
    expect(state?.pool).toEqual({ status, runner: RUNNER });
  }
});

test("a status that is not known says nothing", () => {
  expect(stateOf(pool(text("u32", "7")))).toBeUndefined();
  expect(stateOf(pool(text("symbol", "2")))).toBeUndefined();
  expect(stateOf(contract([], V2))).toBeUndefined();
});

test("the same number in other code says nothing", () => {
  expect(stateOf(pool(text("u32", "4"), "11".repeat(32)))).toBeUndefined();
});

test("a contract is paused when it keeps that it is", () => {
  for (const key of [named("Paused"), word("PAUSED")]) {
    expect(stateOf(contract([[key, on]]))?.stopped).toBe("Paused");
    expect(stateOf(contract([[key, off]]))).toEqual({});
  }
});

test("a switch for each thing to do tells which of them are off", () => {
  expect(
    stateOf(
      contract([
        [named("IsKilledSwap"), on],
        [named("IsKilledDeposit"), on],
        [named("ClaimKilled"), off],
      ]),
    )?.stopped,
  ).toBe("No swaps or deposits");
  expect(stateOf(contract([[named("IsKilledSwap"), off]]))).toEqual({});
});

test("what only sounds like a pause says nothing", () => {
  const others: [ScDisplay, ScDisplay][] = [
    [named("EmergencyMode"), on],
    [named("PauseAdmin"), text("string", "true")],
    [named("Pausers"), on],
    [named("Paused"), { kind: "vec", type: "vec", items: [on, off] }],
    [named("Paused"), text("string", "true")],
    [
      { ...named("Paused"), items: [word("Paused"), word("BTC")] } as ScDisplay,
      on,
    ],
    [named("Status"), text("u32", "4")],
  ];
  for (const entry of others) {
    expect(stateOf(contract([entry]))).toBeUndefined();
  }
});

test("a token of the network has no switch of that kind", () => {
  expect(
    stateOf({
      executable: { kind: "stellarAsset" },
      storage: [{ key: named("Paused"), value: on }],
    }),
  ).toBeUndefined();
});

test("only a plain yes or no question is asked", () => {
  const code = (
    name: string,
    inputs: string[] = [],
    outputs = ["bool"],
  ): ContractInterfaceInfo => ({
    functions: [
      {
        name,
        doc: "",
        inputs: inputs.map((type) => ({ name: "of", type })),
        outputs,
      },
    ],
    errors: [],
  });
  expect(questionIn(code("is_paused"))).toBe("is_paused");
  expect(questionIn(code("paused"))).toBe("paused");
  expect(questionIn(code("paused", ["Address"]))).toBeUndefined();
  expect(questionIn(code("paused", [], ["u32"]))).toBeUndefined();
  expect(questionIn(code("pause", [], ["bool"]))).toBeUndefined();
  expect(questionIn(undefined)).toBeUndefined();
  expect(stateFrom(true).stopped).toBe("Paused");
  expect(stateFrom(false)).toEqual({});
});
