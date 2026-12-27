import { expect, test } from "vitest";
import type { InstanceEntry } from "./contract";
import { inChargeOf } from "./contract-admin";
import type { ScDisplay } from "./scval";

const word = (text: string): ScDisplay => ({ kind: "text", type: "sym", text });
const list = (...items: ScDisplay[]): ScDisplay => ({
  kind: "vec",
  type: "vec",
  items,
});
const address = (value: string): ScDisplay => ({
  kind: "address",
  type: "address",
  address: value,
});

function keeping(...storage: [ScDisplay, ScDisplay][]): InstanceEntry {
  return {
    executable: { kind: "wasm", wasmHash: "a".repeat(64) },
    storage: storage.map(([key, value]) => ({ key, value })),
  };
}

test("finds the admin in each of the ways contracts write it", () => {
  const role: ScDisplay = {
    kind: "map",
    type: "map",
    entries: [{ key: word("role"), value: word("admin") }],
  };
  for (const key of [word("ADMIN"), word("admin"), list(word("Admin")), role]) {
    expect(inChargeOf(keeping([key, address("GA")]))).toEqual({
      role: "Admin",
      address: "GA",
    });
  }
  expect(
    inChargeOf(keeping([word("Admin"), list(address("GA"))]))?.address,
  ).toBe("GA");
});

test("calls it what the contract calls it", () => {
  expect(inChargeOf(keeping([list(word("Owner")), address("GO")]))).toEqual({
    role: "Owner",
    address: "GO",
  });
  expect(
    inChargeOf(keeping([list(word("Interfaces_Owner")), address("GO")]))?.role,
  ).toBe("Owner");
  expect(
    inChargeOf(
      keeping(
        [list(word("Manager")), address("GM")],
        [word("owner"), address("GO")],
        [word("Admin"), address("GA")],
      ),
    ),
  ).toEqual({ role: "Admin", address: "GA" });
});

test("nobody is taken for the admin who is not", () => {
  const nobody = [
    keeping(),
    keeping([word("PendingAdmin"), address("GA")]),
    keeping([list(word("Admin"), word("Old")), address("GA")]),
    keeping([word("Admin"), word("GA")]),
    // which one of them it is, nobody knows
    keeping([word("Admin"), list(address("GA"), address("GB"))]),
  ];
  for (const instance of nobody) {
    expect(inChargeOf(instance)).toBeUndefined();
  }
});

test("for the contract of a token it is who can make more of it", () => {
  const storage = keeping([list(word("Admin")), address("GI")]).storage;
  const executable = { kind: "stellarAsset" } as const;
  expect(inChargeOf({ executable, storage })).toEqual({
    role: "Admin",
    address: "GI",
  });
  expect(inChargeOf({ executable, storage: [] })).toBeUndefined();
});
