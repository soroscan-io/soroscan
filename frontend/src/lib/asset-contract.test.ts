// @vitest-environment node
import { Asset, Networks } from "@stellar/stellar-sdk";
import { expect, test, vi } from "vitest";
import { assetContract } from "./asset-contract";
import { NETWORK_IDS, NETWORKS } from "./network";

// the library does not take the byte arrays of a simulated browser, and the
// list of networks looks at the address of the page
vi.hoisted(() =>
  vi.stubGlobal("window", { location: { hostname: "soroscan.io" } }),
);

const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const AQUARIUS = "GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA";

test("known tokens have the contract the network gave them", () => {
  expect(assetContract("mainnet", "USDC", CIRCLE)).toBe(
    "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  );
  for (const network of NETWORK_IDS) {
    expect(assetContract(network, "XLM")).toBe(NETWORKS[network].xlmContract);
  }
});

test("every length of a code agrees with the library of the network", () => {
  const passphrases = {
    mainnet: Networks.PUBLIC,
    testnet: Networks.TESTNET,
    futurenet: Networks.FUTURENET,
  };
  const codes = Array.from({ length: 12 }, (_, index) =>
    "aB3dE6gH9jK2".slice(0, index + 1),
  );
  for (const network of NETWORK_IDS) {
    for (const code of codes) {
      expect(assetContract(network, code, AQUARIUS)).toBe(
        new Asset(code, AQUARIUS).contractId(passphrases[network]),
      );
    }
  }
});

test("the same code of somebody else has another contract", () => {
  expect(assetContract("mainnet", "USDC", AQUARIUS)).not.toBe(
    assetContract("mainnet", "USDC", CIRCLE),
  );
});
