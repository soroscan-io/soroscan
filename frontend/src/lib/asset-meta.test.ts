import { expect, test } from "vitest";
import { assetName } from "./asset-meta";

test.each([
  [{ name: "Wine of 2025" }, "Wine of 2025"],
  [{ name: "wine2025" }, undefined],
  [{ name: "Wine 2025" }, undefined],
  [{ name: "" }, undefined],
  [{}, undefined],
  [null, undefined],
])("of %j the name that says more than the code is %j", (said, name) => {
  expect(assetName("WINE2025", said)).toBe(name);
});
