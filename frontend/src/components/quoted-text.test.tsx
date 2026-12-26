import { expect, test } from "vitest";
import { renderInApp } from "@/test-app";
import { QuotedText } from "./quoted-text";

const ACCOUNT = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";

test("an address in a string leads to its page", () => {
  const { container } = renderInApp(<QuotedText value={`USD:${ACCOUNT}`} />);
  expect(container.textContent).toBe('"USD:GADQ...OZPI"');
  expect(container.querySelector("a")?.getAttribute("href")).toBe(
    `/account/${ACCOUNT}`,
  );
});

test("every address in a string is one, and the text around it can wrap", () => {
  const text = `${ACCOUNT} pays ${ACCOUNT}, then stops`;
  const { container } = renderInApp(<QuotedText value={text} />);
  expect(container.textContent).toBe(
    '"GADQ...OZPI pays GADQ...OZPI, then stops"',
  );
  expect(container.querySelectorAll("a")).toHaveLength(2);
  const unbroken = [...container.querySelectorAll(".whitespace-nowrap")];
  expect(unbroken.map(({ textContent }) => textContent)).toEqual([
    '"GADQ...OZPI',
    "GADQ...OZPI",
  ]);
});

test("what only looks like an address stays text", () => {
  const typo = `${ACCOUNT.slice(0, -1)}A`;
  for (const text of ["", "native", typo, `X${ACCOUNT}`]) {
    const { container } = renderInApp(<QuotedText value={text} />);
    expect(container.textContent).toBe(`"${text}"`);
    expect(container.querySelector("a")).toBeNull();
  }
});

test("a string cannot reorder what stands around it", () => {
  const { container } = renderInApp(<QuotedText value={"a\u202Eb"} />);
  expect(container.textContent).toBe('"a\uFFFDb"');
});
