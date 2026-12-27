import { expect, test } from "vitest";
import { hexOf } from "@/lib/hex";
import { build, commit, repository } from "./build-records.fixture";
import { plainSignature, readCertificate } from "./certificate";

function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

test("reads what the authority wrote down about a build", () => {
  const { rawBytes } = build.bundle.verificationMaterial.certificate;
  const { claims } = readCertificate(bytesOf(rawBytes));
  expect(claims.get(8)).toBe("https://token.actions.githubusercontent.com");
  expect(claims.get(11)).toBe("github-hosted");
  expect(claims.get(12)).toBe(`https://github.com/${repository}`);
  expect(claims.get(13)).toBe(commit);
  // the first ones are written without a kind, and would come out wrong
  expect(Math.min(...claims.keys())).toBe(8);
});

test("a certificate that ends too early is refused", () => {
  const { rawBytes } = build.bundle.verificationMaterial.certificate;
  const bytes = bytesOf(rawBytes);
  expect(() => readCertificate(bytes.subarray(0, 500))).toThrow();
  expect(() => readCertificate(new Uint8Array())).toThrow();
  expect(() => readCertificate(new Uint8Array([2, 1, 5]))).toThrow();
});

test("both numbers of a signature get their full width", () => {
  // the first has a zero in front that marks it as positive, the second one
  // is shorter than the rest because it begins with zeros
  const signature = [0x30, 9, 2, 5, 0, 0x81, 2, 3, 4, 2, 0];
  signature.splice(-2, 2, 2, 2, 7, 8);
  signature[1] = signature.length - 2;
  expect(hexOf(plainSignature(new Uint8Array(signature), 4))).toBe(
    "81020304" + "00000708",
  );
});
