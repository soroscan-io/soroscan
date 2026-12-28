import { expect, test } from "vitest";
import { signatureChecks } from "./signature-checks";
import { imports, notes, wasmWith } from "./wasm.fixture";

test("names every kind that the code can ask the network to check", () => {
  // c.1 makes a hash, and l.A is something else with the same letter
  const wasm = wasmWith(imports("c.B", "c.1", "l.A", "c.0"));
  expect(signatureChecks(wasm)).toEqual(["ed25519", "ml_dsa_65"]);
  expect(
    signatureChecks(
      wasmWith(imports("c.0", "c.2", "c.3", "c.A", "c.B", "c.C")),
    ),
  ).toHaveLength(6);
});

test("a word about it proves nothing, and broken code says nothing", () => {
  expect(signatureChecks(wasmWith(notes({ desc: "c.B" })))).toEqual([]);
  const wasm = wasmWith(imports("c.B"));
  expect(signatureChecks(wasm.subarray(0, wasm.length - 1))).toEqual([]);
});
