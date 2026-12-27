import { expect, test } from "vitest";
import { readPageText } from "./page-text";

const ACCOUNT = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const HASH = "ab".repeat(32);

function textOf(html: string): string {
  document.body.innerHTML = `<main>${html}</main>`;
  return readPageText(document.querySelector("main")!);
}

test("ids the page shortens are written out in full", () => {
  expect(
    textOf(`<p>paid by
      <span data-address="${ACCOUNT}"><bdi aria-hidden="true">GA5Z...KZVN</bdi></span>
      <a href="/tx/${HASH}">3s ago</a></p>`),
  ).toBe(`paid by ${ACCOUNT} 3s ago (transaction ${HASH})`);
});

test("what is known about an id is read with it", () => {
  expect(
    textOf(
      `<p>opened by <span data-address="${ACCOUNT}" data-known="Reported"></span></p>`,
    ),
  ).toBe(`opened by Reported ${ACCOUNT}`);
});

test("an asset names its issuer once", () => {
  const link = `<a href="/asset/USDC-${ACCOUNT}">USDC</a>`;
  expect(textOf(`<p>5 ${link}</p><p>7 ${link}</p>`)).toBe(
    `5 USDC (asset USDC-${ACCOUNT})\n7 USDC`,
  );
});

test("words stay as far apart as they look", () => {
  expect(
    textOf(`<div style="display: flex"><b>called</b><b>swap</b></div>
      <p>0.001<span>82</span> XLM</p>`),
  ).toBe("called swap\n0.00182 XLM");
});

test("the open one of several tabs is told apart", () => {
  const tab = (name: string, isOpen: boolean) =>
    `<button role="tab" aria-selected="${isOpen}">${name}</button>`;
  expect(
    textOf(`<p>${tab("24 hours", false)} ${tab("7 days", true)}</p>`),
  ).toBe("24 hours 7 days (open)");
});

test("rows stay apart, and what nobody sees is left out", () => {
  expect(
    textOf(`<h1>Contract</h1>
      <div hidden>closed tab</div>
      <div style="display: none">desktop only</div>
      <div aria-hidden="true">icon</div>
      <table><tbody>
        <tr><td>plant</td><td>0.001 XLM</td></tr>
        <tr><td>work</td><td>0.002 XLM</td></tr>
      </tbody></table>`),
  ).toBe("Contract\nplant | 0.001 XLM |\nwork | 0.002 XLM |");
});

test("a long page is cut", () => {
  expect(textOf(`<p>${"x".repeat(9000)}</p>`)).toHaveLength(6000);
});
