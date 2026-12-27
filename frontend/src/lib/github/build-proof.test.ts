import { expect, test, vi } from "vitest";
import { proofFrom } from "./build-proof";
import {
  build,
  commit,
  hash,
  ownBuild,
  release,
  repository,
} from "./build-records.fixture";
import { readCertificate } from "./certificate";

vi.mock("./certificate", async (importOriginal) => {
  const real = await importOriginal<typeof import("./certificate")>();
  return { ...real, readCertificate: vi.fn(real.readCertificate) };
});

const built = { repository, hash };

/** The same record with another payload, under the signature it had. */
function rewritten(change: (payload: string) => string) {
  const { dsseEnvelope } = build.bundle;
  const payload = change(atob(dsseEnvelope.payload));
  return {
    bundle: {
      ...build.bundle,
      dsseEnvelope: { ...dsseEnvelope, payload: btoa(payload) },
    },
  };
}

test("a record of the build names the commit it was made from", async () => {
  expect(await proofFrom([build], built)).toEqual({ kind: "built", commit });
  // GitHub takes no notice of capital letters in a name
  const shouted = { hash, repository: repository.toUpperCase() };
  expect(await proofFrom([build], shouted)).toEqual({ kind: "built", commit });
});

test("a build by steps of the author says where to read them", async () => {
  const { record, steps: ownSteps, ...built } = ownBuild;
  expect(await proofFrom([record], built)).toEqual({
    kind: "built",
    commit: ownBuild.commit,
    ownSteps,
  });
});

test("of two builds the one by the common steps counts", async () => {
  const read = vi.mocked(readCertificate).getMockImplementation()!;
  vi.mocked(readCertificate).mockImplementationOnce((bytes) => {
    const certificate = read(bytes);
    const claims = new Map(certificate.claims).set(
      9,
      "https://github.com/a/b/.github/workflows/own.yml@refs/heads/main",
    );
    return { ...certificate, claims };
  });
  expect(await proofFrom([build, build], built)).toEqual({
    kind: "built",
    commit,
  });
});

test("the record of a release says nothing about a build", async () => {
  expect(await proofFrom([release], built)).toEqual({ kind: "none" });
  expect(await proofFrom([release, build], built)).toEqual({
    kind: "built",
    commit,
  });
});

test("nothing is proven without a record", async () => {
  expect(await proofFrom([], built)).toEqual({ kind: "none" });
});

test("a build of other code, or from elsewhere, proves nothing here", async () => {
  expect(
    await proofFrom([build], { repository, hash: "a".repeat(64) }),
  ).toEqual({ kind: "none" });
  expect(await proofFrom([build], { repository: "a/b", hash })).toEqual({
    kind: "none",
  });
});

test("a build that ran anywhere but at GitHub proves nothing", async () => {
  const read = vi.mocked(readCertificate).getMockImplementation()!;
  // who vouches for the build, and on whose machine it ran
  for (const claim of [8, 11]) {
    vi.mocked(readCertificate).mockImplementationOnce((bytes) => {
      const certificate = read(bytes);
      const claims = new Map(certificate.claims).set(claim, "somebody else");
      return { ...certificate, claims };
    });
    expect(await proofFrom([build], built)).toEqual({ kind: "none" });
  }
});

test("whoever changes a record cannot sign it again", async () => {
  const other = "a".repeat(64);
  expect(
    await proofFrom([rewritten((payload) => payload.replace(hash, other))], {
      repository,
      hash: other,
    }),
  ).toEqual({ kind: "unclear" });
  // only a space more, which changes nothing it says
  expect(
    await proofFrom([rewritten((payload) => `${payload} `)], built),
  ).toEqual({ kind: "unclear" });
});

test("a certificate that no authority signed counts for nothing", async () => {
  const { certificate } = build.bundle.verificationMaterial;
  const forged = atob(certificate.rawBytes).replaceAll(
    "blend-capital/",
    "somebody-abcd/",
  );
  const record = {
    bundle: {
      ...build.bundle,
      verificationMaterial: { certificate: { rawBytes: btoa(forged) } },
    },
  };
  expect(
    await proofFrom([record], {
      repository: "somebody-abcd/blend-contracts-v2",
      hash,
    }),
  ).toEqual({ kind: "unclear" });
});

test("a record that cannot be read is no answer either way", async () => {
  for (const record of [undefined, {}, { bundle: null }, "text"]) {
    expect(await proofFrom([record], built)).toEqual({ kind: "unclear" });
  }
});
