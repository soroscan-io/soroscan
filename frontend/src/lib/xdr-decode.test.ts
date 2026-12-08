import { expect, test } from "vitest";
import { decodeXdrJson } from "./xdr-decode";

test("an envelope authorized with address v2 credentials decodes in full", async () => {
  const { envelope } = await import("./ledger-lake-protocol30.fixture");
  const text = JSON.stringify(
    await decodeXdrJson(envelope, "TransactionEnvelope"),
  );

  expect(text).toContain(
    '"address_v2":{"address":"GDKHEHNM7M5EHIKKCAG7SZZGX6POTB6REAN4DDT7J3PASJMXMQASEZMI"',
  );
  expect(text).toContain('"function_name":"withdraw"');
});

test("bytes that are not the named type decode to nothing", async () => {
  await expect(
    decodeXdrJson("AAAA", "TransactionEnvelope"),
  ).resolves.toBeUndefined();
  await expect(
    decodeXdrJson("not base64!!!", "TransactionResult"),
  ).resolves.toBeUndefined();
});
