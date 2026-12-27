import { fetchJsonWithFailover, UpstreamError } from "@/lib/failover";
import { proofFrom, type BuildProof } from "@/lib/github/build-proof";

const API = "https://api.github.com";
const NOT_FOUND = 404;

/** Asks GitHub whether it built the file with this hash in a repository. */
export async function fetchBuildProof(
  repository: string,
  hash: string,
  signal?: AbortSignal,
): Promise<BuildProof> {
  const { ok, status, body } = await fetchJsonWithFailover<{
    attestations?: unknown;
  }>(
    [API],
    `/repos/${repository}/attestations/sha256:${hash}`,
    // the last version that sends the records themselves, until March 2028
    { headers: { "X-GitHub-Api-Version": "2022-11-28" } },
    signal,
  );
  if (status === NOT_FOUND) {
    return { kind: "none" };
  }
  if (!ok || !Array.isArray(body?.attestations)) {
    throw new UpstreamError(`github responded ${status}`, status);
  }
  return proofFrom(body.attestations, { repository, hash });
}
