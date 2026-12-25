import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import xlmIcon from "@/assets/xlm.svg";
import { AssetIcon } from "./asset-icon";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

function imageSources(container: HTMLElement) {
  return [...container.querySelectorAll("img")].map((img) =>
    img.getAttribute("src"),
  );
}

test("native XLM shows the bundled logo", () => {
  const { container } = render(<AssetIcon code="XLM" />);
  expect(imageSources(container)).toEqual([xlmIcon]);
});

test("an issued asset named XLM never shows the native logo", () => {
  const { container } = render(<AssetIcon code="XLM" issuer={ISSUER} />);
  expect(imageSources(container)).not.toContain(xlmIcon);
});
