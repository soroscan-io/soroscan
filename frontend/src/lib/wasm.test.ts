import { expect, test } from "vitest";
import { customSection as readCustom, importsOf } from "./wasm";
import { customSection, imports, notes, wasmWith } from "./wasm.fixture";

const TYPES = [1, 4, 1, 0x60, 0, 0];

test("finds a section by its name, and joins those that share one", () => {
  const long = Array.from({ length: 300 }, (_, index) => index % 256);
  const wasm = wasmWith(
    TYPES,
    customSection("name", [9, 9]),
    customSection("wanted", long),
    customSection("wanted", [1, 2]),
  );
  expect([...readCustom(wasm, "wanted")]).toEqual([...long, 1, 2]);
  expect([...readCustom(wasm, "missing")]).toEqual([]);
});

test("names every function that comes from outside", () => {
  const many = Array.from({ length: 200 }, (_, index) => `x.${index}`);
  expect(importsOf(wasmWith(TYPES, imports("l.6", "a.0")))).toEqual([
    "l.6",
    "a.0",
  ]);
  expect(importsOf(wasmWith(imports(...many)))).toEqual(many);
  expect(importsOf(wasmWith(TYPES))).toEqual([]);
});

test("a file that is cut off or not what it says is refused", () => {
  const wasm = wasmWith(notes({ title: "Pool" }), imports("l.6"));
  expect(() => importsOf(wasm.subarray(0, wasm.length - 1))).toThrow();
  expect(() => readCustom(wasm.subarray(0, 12), "name")).toThrow();
  expect(() => importsOf(wasmWith([2, 0xff, 0xff, 0xff, 0xff, 0xff]))).toThrow(
    "does not end",
  );
  // a memory from outside, which the network does not offer
  expect(() => importsOf(wasmWith([2, 7, 1, 1, 97, 1, 98, 2, 0]))).toThrow(
    "nothing but functions",
  );
});
