import { expect, test } from "vitest";
import { NO_LABELS } from "./labels";
import { reportedWebsiteIn } from "./reported-websites";

const report = {
  note: "Asks for the recovery phrase of its visitors.",
  source: "https://github.com/soroscan-io/address-labels/issues/7",
};
const labels = {
  ...NO_LABELS,
  domains: new Map([
    ["bad.example", report],
    ["worse.example", report],
  ]),
};
const found = (text: string) => reportedWebsiteIn(labels, text)?.domain;

test.each([
  "bad.example",
  " BAD.EXAMPLE ",
  "https://www.bad.example/claim?to=1",
  "https://bad.example:8443",
  "alice*bad.example",
  "help@bad.example",
  "Get 10,000 XLM at bad.example!",
  "Is it safe? (bad.example)",
  "**bad.example**",
  "Website:bad.example",
  "https://good.example/?next=https://bad.example/",
  "bad.example or worse.example",
])("the reported website is found in: %s", (text) => {
  expect(found(text)).toBe("bad.example");
});

test.each([
  "",
  "bad",
  "good.example",
  "alice*good.example",
  "notbad.example",
  "bad.example.com",
  "It is a bad example.",
])("no reported website is found in: %s", (text) => {
  expect(found(text)).toBeUndefined();
});
