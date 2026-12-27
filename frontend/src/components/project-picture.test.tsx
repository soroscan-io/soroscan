import { fireEvent } from "@testing-library/react";
import { expect, test } from "vitest";
import { assetIconUrl } from "@/lib/indexer/client";
import type { Project } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { ProjectPicture } from "./project-picture";

const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const LOGO = "https://soroscan-io.github.io/address-labels/logos/blend.png";
const TOKEN = { code: "BLND", issuer: ISSUER };

const PROJECT: Project = {
  id: "blend",
  name: "Blend",
  kind: "defi",
  about: "People lend and borrow tokens here.",
  tokens: [TOKEN],
  addresses: [ISSUER],
};

/** Where its picture comes from: a link, or else the drawing of its face. */
function pictureOf(part: Partial<Project>) {
  const { container } = renderInApp(
    <ProjectPicture
      project={{ ...PROJECT, ...part }}
      size={32}
      face={<b>face</b>}
    />,
  );
  const image = () => container.querySelector("img");
  return {
    image,
    shown: () => image()?.getAttribute("src") ?? container.textContent,
    lose: () => fireEvent.error(image()!),
  };
}

test("a project shows its logo, or its main token, or its face", () => {
  const icon = assetIconUrl("mainnet", "BLND", ISSUER);
  const withLogo = pictureOf({ logo: LOGO });
  expect(withLogo.shown()).toBe(LOGO);
  // its room is there before it is, and its name stands beside it
  expect(withLogo.image()).toMatchObject({ width: 32, height: 32, alt: "" });
  expect(pictureOf({}).shown()).toBe(icon);
  expect(pictureOf({ tokens: [] }).shown()).toBe("face");
});

test("a logo that cannot be loaded gives way to what comes next", () => {
  const withToken = pictureOf({ logo: LOGO });
  withToken.lose();
  expect(withToken.shown()).toBe(assetIconUrl("mainnet", "BLND", ISSUER));

  const withoutToken = pictureOf({ logo: LOGO, tokens: [] });
  withoutToken.lose();
  expect(withoutToken.shown()).toBe("face");
});
