import { render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useSeo } from "./seo";

const OWN_PICTURE = "https://soroscan.io/preview/account/GABC.png";

function Page(props: Parameters<typeof useSeo>[0]) {
  useSeo(props);
  return null;
}

const contentOf = (selector: string) =>
  document.head.querySelector(selector)?.getAttribute("content");

beforeEach(() => {
  window.history.replaceState(null, "", "/account/GABC");
  document.head.innerHTML = `
    <title>Kraken account GABC - Soroscan</title>
    <meta name="description" content="Kraken holds 12 XLM." />
    <meta property="og:url" content="https://soroscan.io/account/GABC" data-page />
    <meta property="og:image" content="${OWN_PICTURE}" />
    <meta name="robots" content="noindex" />
  `;
});

afterEach(() => {
  document.head.innerHTML = "";
});

test("what the server wrote about the opened page stays", () => {
  const { rerender } = render(<Page title="Account GABC - Soroscan" />);
  rerender(<Page title="Kraken - Soroscan" description="An exchange." />);

  expect(document.title).toBe("Kraken account GABC - Soroscan");
  expect(contentOf('meta[name="description"]')).toBe("Kraken holds 12 XLM.");
  expect(contentOf('meta[property="og:image"]')).toBe(OWN_PICTURE);
  expect(contentOf('meta[name="robots"]')).toBe("noindex");
});

test("the next page has nothing of the opened one", () => {
  const { rerender } = render(<Page title="Account GABC - Soroscan" />);
  window.history.pushState(null, "", "/ledger/5");
  rerender(<Page title="Ledger 5 - Soroscan" description="Ledger 5." />);

  expect(document.title).toBe("Ledger 5 - Soroscan");
  expect(contentOf('meta[name="description"]')).toBe("Ledger 5.");
  expect(contentOf('meta[property="og:url"]')).toBe(
    "https://soroscan.io/ledger/5",
  );
  expect(contentOf('meta[property="og:image"]')).toBe(
    "https://soroscan.io/og-image.png",
  );
  expect(contentOf('meta[name="robots"]')).toBeUndefined();

  // and it is not taken for the opened page when the visitor comes back
  window.history.pushState(null, "", "/account/GABC");
  rerender(<Page title="Account GABC - Soroscan" />);
  expect(document.title).toBe("Account GABC - Soroscan");
});

test("the app can find out that nothing is there", () => {
  document.head.querySelector('meta[name="robots"]')!.remove();
  const { rerender } = render(<Page title="Account GABC - Soroscan" />);
  expect(contentOf('meta[name="robots"]')).toBeUndefined();

  rerender(<Page title="Account GABC - Soroscan" noindex />);
  expect(contentOf('meta[name="robots"]')).toBe("noindex");
});
