import { fireEvent } from "@testing-library/react";
import { expect, test } from "vitest";
import xlmIcon from "@/assets/xlm.svg";
import { assetIconUrl } from "@/lib/indexer/client";
import type { Labels } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { AssetIcon, AssetLogo } from "./asset-icon";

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

test("a warning about the issuer of a token stands beside its logo", () => {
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

  const givenUp = renderInApp(icon, {
    names: new Map([
      [ISSUER, { name: "Old", kind: "issuer", source, tags: ["do-not-use"] }],
    ]),
    reports: new Map(),
  });
  expect(givenUp.container.querySelector("svg")).not.toBeNull();
  expect(givenUp.container.textContent).toBe("From an issuer not to use: ");
});

const LOGO = "https://soroscan-io.github.io/address-labels/logos/blend.png";
const SOURCE = "https://docs.blend.capital/mainnet-deployments";
const WITH_PROJECT: Labels = {
  names: new Map([
    [ISSUER, { name: "Blend", kind: "defi", source: SOURCE, project: "blend" }],
  ]),
  reports: new Map(),
  projects: new Map([
    [
      "blend",
      {
        id: "blend",
        name: "Blend",
        kind: "defi",
        about: "People lend and borrow tokens here.",
        logo: LOGO,
        tokens: [{ code: "BLND", issuer: ISSUER }],
        addresses: [ISSUER],
      },
    ],
  ]),
};

test("a token whose issuer published no logo wears that of its project", () => {
  const { container } = renderInApp(
    <AssetLogo code="BLND" issuer={ISSUER} />,
    WITH_PROJECT,
  );
  expect(imageSources(container)).toEqual([
    assetIconUrl("mainnet", "BLND", ISSUER),
  ]);
  fireEvent.error(container.querySelector("img")!);
  expect(imageSources(container)).toEqual([LOGO]);
  fireEvent.error(container.querySelector("img")!);
  expect(imageSources(container)).toEqual([]);
  expect(container.querySelector("[data-glyph=B]")).not.toBeNull();
});

test("a token with a logo of its own in the list wears that one first", () => {
  const own = LOGO.replace("blend", `BLND-${ISSUER}`);
  const project = WITH_PROJECT.projects!.get("blend")!;
  const tokens = [{ code: "BLND", issuer: ISSUER, logo: own }];
  const { container } = renderInApp(<AssetLogo code="BLND" issuer={ISSUER} />, {
    ...WITH_PROJECT,
    projects: new Map([["blend", { ...project, tokens }]]),
  });
  expect(imageSources(container)).toEqual([own]);
});

test("another token of the same issuer does not borrow that logo", () => {
  const { container } = renderInApp(
    <AssetLogo code="BTC" issuer={ISSUER} />,
    WITH_PROJECT,
  );
  fireEvent.error(container.querySelector("img")!);
  expect(imageSources(container)).toEqual([]);
});
