import { expect, test } from "vitest";
import type { TraceCall } from "@/lib/tx-trace";
import { renderInApp } from "@/test-app";
import { CallTree } from "./call-tree";

const HOLDER = "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI";
const CIRCLE = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const USDC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const STRANGER = "CAS5PJYZQ74Z7W3YO24J6MX47WG6UFY52Z4JESCAE5I4COZFPAN664B3";

function burnOf(assetTopic: string, contract = USDC): TraceCall {
  return {
    fn: "burn",
    args: [],
    calls: [],
    seq: 0,
    events: [
      {
        seq: 0,
        contract,
        topics: [
          { kind: "text", type: "sym", text: "burn" },
          { kind: "address", type: "address", address: HOLDER },
          { kind: "text", type: "str", text: assetTopic },
        ],
        data: { kind: "text", type: "i128", text: "10000000" },
      },
    ],
  };
}

function textOf(call: TraceCall): string {
  const { container } = renderInApp(<CallTree calls={[call]} />);
  return container.textContent;
}

test("a burned amount is shown with its token", () => {
  expect(textOf(burnOf(`USDC:${CIRCLE}`))).toContain("1 USDC from GADQ");
});

test("a contract that only claims to be a token gets no such line", () => {
  const text = textOf(burnOf(`USDC:${CIRCLE}`, STRANGER));
  expect(text).toContain("10000000i128");
  expect(text).not.toContain("1 USDC");
});

test("an event cannot reorder the page through its text", () => {
  const text = textOf(burnOf(`US\u202EDC:${CIRCLE}`));
  expect(text).toContain("US\uFFFDDC:");
  expect(text).not.toContain("\u202E");
});
