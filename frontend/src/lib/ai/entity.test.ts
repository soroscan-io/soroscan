import { expect, test } from "vitest";
import { firstRefIn, routeEntityFromPath } from "./entity";

const ACCOUNT = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

test("reads the entity a page is about from its path", () => {
  expect(routeEntityFromPath(`/account/${ACCOUNT}`)).toEqual({
    kind: "account",
    id: ACCOUNT,
  });
  expect(routeEntityFromPath("/asset/XLM")).toEqual({
    kind: "asset",
    id: "XLM",
  });
});

test("an escaped path segment is decoded before it is read", () => {
  expect(routeEntityFromPath(`/asset/USDC%2D${ACCOUNT}`)).toEqual({
    kind: "asset",
    id: `USDC-${ACCOUNT}`,
  });
});

test.each(["tx", "account", "contract", "ledger", "asset"])(
  "a broken escape in a %s path yields no entity",
  (segment) => {
    expect(routeEntityFromPath(`/${segment}/%zz`)).toBeNull();
  },
);

test("a question names its subject by id or by the word ledger", () => {
  expect(firstRefIn(`what does ${ACCOUNT} hold?`)).toEqual({
    kind: "account",
    id: ACCOUNT,
  });
  expect(firstRefIn("how busy was ledger #66183668?")).toEqual({
    kind: "ledger",
    id: "66183668",
  });
  expect(firstRefIn("is a fee of 66183668 stroops high?")).toBeNull();
});
