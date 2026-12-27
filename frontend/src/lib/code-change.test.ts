import { expect, test } from "vitest";
import { canReplaceCode } from "./code-change";
import { imports, notes, wasmWith } from "./wasm.fixture";

test("code can only be replaced by a contract that can ask for it", () => {
  // the second one takes the code of another contract, which can change it
  for (const asks of ["l.6", "l.j"]) {
    expect(canReplaceCode(wasmWith(imports("b._", asks, "x.1")))).toBe(true);
  }
  expect(canReplaceCode(wasmWith(imports("b._", "l.8", "x.6")))).toBe(false);
  expect(canReplaceCode(wasmWith())).toBe(false);
});

test("a word about it proves nothing", () => {
  const wasm = wasmWith(imports("l.8"), notes({ desc: "upgrade l.6" }));
  expect(canReplaceCode(wasm)).toBe(false);
});

test("code that cannot be read is no answer either way", () => {
  const wasm = wasmWith(imports("l.6"));
  expect(canReplaceCode(wasm.subarray(0, wasm.length - 1))).toBeUndefined();
});
