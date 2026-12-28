import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { Brief } from "@/lib/brief";
import type { Labels } from "@/lib/labels";
import { renderInApp } from "@/test-app";
import { Address } from "./address";
import { UntrustedText } from "./untrusted-text";

const FULL = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

const source = "https://github.com/soroscan-io/directory/issues/7";
const NAMED: Labels = {
  names: new Map([[FULL, { name: "Big Exchange", kind: "exchange", source }]]),
  reports: new Map(),
};
const REPORTED: Labels = {
  names: new Map(),
  reports: new Map([[FULL, { note: "Poses as somebody else.", source }]]),
};

afterEach(() => {
  vi.restoreAllMocks();
});

test("shows the truncated address with the full value for screen readers", () => {
  renderInApp(<Address value={FULL} />);

  expect(screen.getByText("GAAZ...CWN7")).toBeDefined();
  expect(screen.getByLabelText(FULL)).toBeDefined();
});

test("copy button writes the full value and announces it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });

  renderInApp(<Address value={FULL} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy full value" }));

  expect(await screen.findByText("Copied")).toBeDefined();
  expect(writeText).toHaveBeenCalledWith(FULL);
});

test("a known name and a warning share the box of the address they are about", () => {
  const { container, unmount } = renderInApp(<Address value={FULL} />, NAMED);
  const box = container.querySelector("[data-address]");
  expect(box?.textContent).toBe("Big ExchangeGAAZ...CWN7");
  unmount();

  const reported = renderInApp(<Address value={FULL} />, REPORTED);
  expect(reported.container.querySelector("[data-warned]")?.textContent).toBe(
    "ReportedGAAZ...CWN7",
  );
});

test("an address its own project warns about has the sign, and the word for who cannot see it", () => {
  const { container } = renderInApp(<Address value={FULL} />, {
    names: new Map([
      [
        FULL,
        {
          name: "Old desk (do not use)",
          kind: "exchange",
          source,
          tags: ["old", "do-not-use"],
        },
      ],
    ]),
    reports: new Map(),
  });
  const box = container.querySelector("[data-warned]");
  expect(box?.textContent).toBe("Do not useOld desk (do not use)GAAZ...CWN7");
  expect(box?.firstElementChild?.tagName).toBe("svg");
  expect(screen.getByText("Do not use").className).toContain("sr-only");
});

test("one of the many addresses of a reported account warns as well", () => {
  const muxed =
    "MAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCAAAAAAAAAAAAWTDC";
  renderInApp(<Address value={muxed} />, REPORTED);
  expect(screen.getByText("Reported")).toBeDefined();
});

test("a warning goes first, a name right before the address", () => {
  const partsWith = (labels: Labels) => {
    const { container, unmount } = renderInApp(
      <Address value={FULL} />,
      labels,
    );
    const box = container.querySelector("[data-address]");
    // a part without words is a picture
    const parts = [...(box?.children ?? [])].map(
      (part) => part.textContent || "picture",
    );
    unmount();
    return parts.slice(0, 4);
  };

  expect(partsWith(REPORTED)).toEqual([
    "picture",
    "Reported",
    "picture",
    "GAAZ...CWN7",
  ]);
  expect(partsWith(NAMED).slice(0, 3)).toEqual([
    "picture",
    "Big Exchange",
    "GAAZ...CWN7",
  ]);
});

test("a pointer to a known address is its name alone", () => {
  const { container, unmount } = renderInApp(
    <Address value={FULL} byName />,
    NAMED,
  );
  expect(container.textContent).toBe("Big Exchange");
  // no box around a name alone, but whoever reads the page gets both
  const box = container.querySelector("[data-address]");
  expect(box?.hasAttribute("data-boxed")).toBe(false);
  expect(box?.getAttribute("data-known")).toBe("Big Exchange");
  expect(
    screen.getByRole("link", { name: "Big Exchange" }).getAttribute("href"),
  ).toBe(`/account/${FULL}`);
  unmount();

  // one that was reported gets the box of the warning
  const { container: both } = renderInApp(<Address value={FULL} byName />, {
    ...NAMED,
    reports: REPORTED.reports,
  });
  expect(both.textContent).toBe("ReportedBig Exchange");
  expect(both.querySelector("[data-boxed]")).not.toBeNull();
  cleanup();

  // nobody knows this one, so it stays an address, and a warning always shows
  const { container: plain } = renderInApp(<Address value={FULL} byName />);
  expect(plain.textContent).toBe("GAAZ...CWN7");
  cleanup();
  const { container: reported } = renderInApp(
    <Address value={FULL} byName />,
    REPORTED,
  );
  expect(reported.textContent).toBe("ReportedGAAZ...CWN7");
});

test("a list to glance at has no button to copy each address", () => {
  renderInApp(
    <Brief value>
      <Address value={FULL} />
    </Brief>,
    REPORTED,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Reported")).toBeDefined();
});

test("the page about an address does not repeat its name", () => {
  const page = (
    <Route path="/account/:address" element={<Address value={FULL} />} />
  );
  const { container } = renderInApp(
    <Routes>{page}</Routes>,
    NAMED,
    `/account/${FULL}`,
  );
  expect(container.textContent).toBe("GAAZ...CWN7");
});

test("near a large face stands the icon of the kind, not a second face", () => {
  const { container } = renderInApp(<Address value={FULL} full byKind />);
  const box = container.querySelector("[data-address]");
  expect(box?.firstElementChild?.tagName).toBe("svg");
  expect(box?.textContent).toBe(FULL);
});

test("a transaction in a list leads to its page, and on its page nowhere", () => {
  const hash = "beef".repeat(16);
  renderInApp(<Address value={hash} byKind />);
  expect(screen.getByRole("link", { name: hash }).getAttribute("href")).toBe(
    `/tx/${hash}`,
  );
  cleanup();
  renderInApp(<Address value={hash} full byKind />);
  expect(screen.queryByRole("link")).toBeNull();
  cleanup();
  // what is not said to be a transaction can be the hash of anything
  renderInApp(<Address value={hash} />);
  expect(screen.queryByRole("link")).toBeNull();
});

test("UntrustedText neutralizes bidi spoofing before rendering", () => {
  render(<UntrustedText value={"safe\u202Egnp.exe"} />);

  expect(screen.getByText("safe\uFFFDgnp.exe")).toBeDefined();
});
