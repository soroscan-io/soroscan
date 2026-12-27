import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { NO_LABELS } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { Website, WebsiteNotice } from "./website";

const report = {
  note: "Asks its visitors for their recovery phrase.",
  source: "https://github.com/soroscan-io/address-labels/issues/7",
};
const labels = { ...NO_LABELS, domains: new Map([["bad.example", report]]) };

test("a website is a link where it should be one", () => {
  const website = <Website name="good.example" maxLength={40} isLink />;
  const { container } = renderInApp(website, labels);
  expect(container.textContent).toBe("good.example");
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "https://good.example",
  );
  expect(container.querySelector("svg")).toBeNull();
});

test("a reported website is never a link, and carries the warning", () => {
  const website = <Website name="Pay.Bad.example" maxLength={40} isLink />;
  const { container } = renderInApp(website, labels);
  expect(container.textContent).toBe("Reported website: Pay.Bad.example");
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.querySelector("svg")).not.toBeNull();
});

test("the notice says which website, what happened, and where that is proven", () => {
  const website = { domain: "bad.example", ...report };
  const alone = renderInApp(<WebsiteNotice website={website} />);
  expect(alone.container.textContent).toBe(
    "The website bad.example was reported: Asks its visitors for their recovery phrase. Read the report",
  );
  expect(screen.getByRole("link").getAttribute("href")).toBe(report.source);

  const ofToken = renderInApp(
    <WebsiteNotice website={website} whose="of this token" />,
  );
  expect(ofToken.container.textContent).toMatch(
    /^The website of this token, bad\.example, was reported: Asks/,
  );
});
