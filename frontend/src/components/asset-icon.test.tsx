import { expect, test } from "vitest";
import xlmIcon from "@/assets/xlm.svg";
import { assetIconUrl } from "@/lib/indexer/client";
import { renderInApp } from "@/test-app";
import { AssetIcon } from "./asset-icon";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function imageSources(container: HTMLElement) {
  return [...container.querySelectorAll("img")].map((img) =>
    img.getAttribute("src"),
  );
}

test("native XLM shows the bundled logo", () => {
  const { container } = renderInApp(<AssetIcon code="XLM" />);
  expect(imageSources(container)).toEqual([xlmIcon]);
});

test("an issued asset named XLM never shows the native logo", () => {
  const { container } = renderInApp(<AssetIcon code="XLM" issuer={ISSUER} />);
  expect(imageSources(container)).not.toContain(xlmIcon);
});

test("a token of a reported issuer carries a warning beside its logo", () => {
  const icon = <AssetIcon code="BTC" issuer={ISSUER} />;
  const trusted = renderInApp(icon);
  expect(trusted.container.querySelector("svg")).toBeNull();

  const note = "Sells a copy of a known token.";
  const source = "https://github.com/soroscan-io/address-labels/issues/7";
  const reported = renderInApp(icon, {
    names: new Map(),
    reports: new Map([[ISSUER, { note, source }]]),
  });
  expect(reported.container.querySelector("svg")).not.toBeNull();
  expect(reported.container.textContent).toBe("From a reported issuer: ");
  expect(imageSources(reported.container)).toEqual([
    assetIconUrl("mainnet", "BTC", ISSUER),
  ]);
});
