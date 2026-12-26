import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { AiRichText } from "./rich-text";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AiAsset } from "@/lib/ai/client";

const HASH = "0690279734cfaefa3725b1d4cfafcddc2860ed5da4d6b62d90d946e9eead0238";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function show(text: string, assets?: AiAsset[]) {
  return render(
    <MemoryRouter>
      <TooltipProvider>
        <AiRichText text={text} assets={assets} />
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function linkTargets() {
  return screen.queryAllByRole("link").map((link) => link.getAttribute("href"));
}

test("ids in an answer become links", () => {
  show(`Transaction ${HASH} was sent by ${ISSUER}.`);
  expect(linkTargets()).toEqual([`/tx/${HASH}`, `/account/${ISSUER}`]);
});

test("an id with a broken checksum stays text", () => {
  const broken = ISSUER.slice(0, -1) + "A";
  const { container } = show(`Sent by ${broken}.`);
  expect(linkTargets()).toEqual([]);
  expect(container.textContent).toContain(broken);
});

test("only the assets an answer names are linked, as whole words", () => {
  show("USDC is not USDCx, and AQUA is unknown.", [
    { code: "USDC", issuer: ISSUER },
  ]);
  expect(linkTargets()).toEqual([`/asset/USDC-${ISSUER}`]);
});

test("a code with pattern characters matches only itself", () => {
  const { container } = show("aXb and more", [{ code: "a.b" }]);
  expect(linkTargets()).toEqual([]);
  expect(container.textContent).toBe("aXb and more");
});

test("text that could reorder the line is replaced", () => {
  const { container } = show("safe\u202Eevil");
  expect(container.textContent).toBe("safe\uFFFDevil");
});
