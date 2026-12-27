import {
  plainSignature,
  readCertificate,
  type Certificate,
} from "@/lib/github/certificate";

interface Build {
  kind: "built";
  commit: string;
  /** where to read the steps of the build, unless it took the common ones */
  ownSteps?: string;
}

/** What GitHub can prove about a file that is said to come from a repository. */
export type BuildProof =
  /** it built exactly this file there, from the source at this commit */
  | Build
  /** it has no record of such a build */
  | { kind: "none" }
  /** it has one that cannot be checked here */
  | { kind: "unclear" };

// the authority that vouches for what runs on GitHub, for public repositories:
// "sigstore-intermediate", in use since April 2022 and until October 2031
const AUTHORITY =
  "MHYwEAYHKoZIzj0CAQYFK4EEACIDYgAE8RVS/ysH+NOvuDZyPIZtilgUF9NlarYpAd9HP1vBBH1U5CV77LSS7s0ZiH4nE7Hv7ptS6LvvR/STk798LVgMzLlJ4HeIfF3tHSaexLcYpSASr1kS0N/RgBJz/9jWCiXn";

const BUILD = "https://slsa.dev/provenance/v1";

// the numbers under which the authority writes down what it checked
const CLAIM = {
  issuer: 8,
  steps: 9,
  stepsCommit: 10,
  machine: 11,
  repository: 12,
  commit: 13,
};
const GITHUB = "https://token.actions.githubusercontent.com";
const OWN_MACHINE = "github-hosted";

// nearly all contracts are built by these. Authors who write steps of their own
// could have a record signed for any file.
const COMMON_STEPS =
  "https://github.com/stellar-expert/soroban-build-workflow/.github/workflows/release.yml";

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

async function isSigned(
  content: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array,
  { curve, hash, size }: { curve: string; hash: string; size: number },
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "spki",
    Uint8Array.from(publicKey),
    { name: "ECDSA", namedCurve: curve },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "ECDSA", hash },
    key,
    plainSignature(signature, size),
    Uint8Array.from(content),
  );
}

interface BuildRecord {
  bundle: {
    dsseEnvelope: {
      payload: string;
      payloadType: string;
      signatures: { sig: string }[];
    };
    verificationMaterial: { certificate: { rawBytes: string } };
  };
}

/** What a record says, and what the authority says about who wrote it. */
interface Opened {
  claims: Certificate["claims"];
  statement: {
    predicateType?: string;
    subject?: { digest?: { sha256?: string } }[];
  };
}

/**
 * Opens the record of a build, and throws when one of its two signatures is
 * wrong. One about something else, like a release, is left alone.
 */
async function open({ bundle }: BuildRecord): Promise<Opened | undefined> {
  const { payload, payloadType, signatures } = bundle.dsseEnvelope;
  const content = bytesOf(payload);
  const statement: Opened["statement"] = JSON.parse(
    new TextDecoder().decode(content),
  );
  if (statement.predicateType !== BUILD) {
    return undefined;
  }
  const { rawBytes } = bundle.verificationMaterial.certificate;
  const certificate = readCertificate(bytesOf(rawBytes));
  const intro = new TextEncoder().encode(
    `DSSEv1 ${payloadType.length} ${payloadType} ${content.length} `,
  );
  const [isVouchedFor, isGenuine] = await Promise.all([
    isSigned(certificate.signed, certificate.signature, bytesOf(AUTHORITY), {
      curve: "P-384",
      hash: "SHA-384",
      size: 48,
    }),
    isSigned(
      Uint8Array.from([...intro, ...content]),
      bytesOf(signatures[0].sig),
      certificate.publicKey,
      { curve: "P-256", hash: "SHA-256", size: 32 },
    ),
  ]);
  if (!isVouchedFor || !isGenuine) {
    throw new Error("a record that nobody known has signed");
  }
  return { claims: certificate.claims, statement };
}

interface Wanted {
  repository: string;
  hash: string;
}

/** The page with the steps, which are named as "file@branch". */
function ownStepsOf(claims: Certificate["claims"]): string | undefined {
  const [file] = claims.get(CLAIM.steps)!.split("@");
  return file.toLowerCase() === COMMON_STEPS
    ? undefined
    : file.replace(
        "/.github/",
        `/blob/${claims.get(CLAIM.stepsCommit)}/.github/`,
      );
}

/** How a file was built, if that is what the record is about. */
function buildOf(
  { claims, statement }: Opened,
  { repository, hash }: Wanted,
): Build | undefined {
  const place = `https://github.com/${repository}`.toLowerCase();
  const isBuild =
    claims.get(CLAIM.issuer) === GITHUB &&
    claims.get(CLAIM.machine) === OWN_MACHINE &&
    claims.get(CLAIM.repository)?.toLowerCase() === place &&
    statement.subject?.some(({ digest }) => digest?.sha256 === hash);
  return isBuild
    ? {
        kind: "built",
        commit: claims.get(CLAIM.commit)!,
        ownSteps: ownStepsOf(claims),
      }
    : undefined;
}

/**
 * Looks for the proof in what GitHub answers. Whoever owns a repository can
 * put any record there, so only what is signed counts, and of that only what
 * the authority has checked itself: which repository, which commit, and that
 * it ran on a machine of GitHub.
 */
export async function proofFrom(
  records: unknown[],
  wanted: Wanted,
): Promise<BuildProof> {
  const builds: Build[] = [];
  let isUnclear = false;
  for (const record of records) {
    try {
      const opened = await open(record as BuildRecord);
      const build = opened && buildOf(opened, wanted);
      if (build !== undefined) {
        builds.push(build);
      }
    } catch {
      isUnclear = true;
    }
  }
  return (
    builds.find(({ ownSteps }) => ownSteps === undefined) ??
    builds.at(0) ?? { kind: isUnclear ? "unclear" : "none" }
  );
}
