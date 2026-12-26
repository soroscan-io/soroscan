import { afterEach, expect, test, vi } from "vitest";
import { fetchNames } from "./directory";

const OKX = "GBGII2C7M4TOEC2MVAZYG3TRFM3ATCCEWANSN4Q3AHEX3NRKXJCVZDEV";
const OTHER = "GAUARSA42RVRSJFA5LXOV5CH73IAANJEQ3NJA2HQADEWNTGSOUZSPNJU";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answerWith(body: unknown) {
  const asked: URL[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(new URL(url));
    return Response.json(body);
  });
  return asked;
}

test("one request names every known address", async () => {
  const asked = answerWith({
    _embedded: {
      records: [
        {
          address: OKX,
          name: "OKX",
          domain: "okx.com",
          tags: ["exchange", 7],
        },
        { address: OTHER },
        null,
      ],
    },
  });
  expect(await fetchNames("mainnet", [OKX, OTHER])).toEqual({
    [OKX]: { name: "OKX", domain: "okx.com", tags: ["exchange"] },
  });
  expect(asked[0].searchParams.getAll("address[]")).toEqual([OKX, OTHER]);
});

test("an answer without a list is an error, not an empty directory", async () => {
  answerWith({ error: "Too many requests" });
  await expect(fetchNames("mainnet", [OKX])).rejects.toThrow();
});

test("nothing is asked where no directory exists", async () => {
  const asked = answerWith({});
  expect(await fetchNames("testnet", [OKX])).toEqual({});
  expect(await fetchNames("mainnet", [])).toEqual({});
  expect(asked).toEqual([]);
});
