import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { resetFailoverState, UpstreamError } from "@/lib/failover";
import {
  build,
  commit,
  hash,
  release,
  repository,
} from "./build-records.fixture";
import { fetchBuildProof } from "./client";

beforeEach(() => {
  resetFailoverState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubGithub(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

test("asks for the records of exactly this file in this repository", async () => {
  const fetchMock = stubGithub(200, { attestations: [release, build] });
  await expect(fetchBuildProof(repository, hash)).resolves.toEqual({
    kind: "built",
    commit,
  });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe(
    `https://api.github.com/repos/${repository}/attestations/sha256:${hash}`,
  );
  expect(new Headers(init?.headers).get("X-GitHub-Api-Version")).toBe(
    "2022-11-28",
  );
});

test("a file that GitHub knows nothing about has no record", async () => {
  stubGithub(404, { message: "Not Found" });
  await expect(fetchBuildProof(repository, hash)).resolves.toEqual({
    kind: "none",
  });
  stubGithub(200, { attestations: [] });
  await expect(fetchBuildProof(repository, hash)).resolves.toEqual({
    kind: "none",
  });
});

test("an answer that is none is a failure and never means no record", async () => {
  for (const status of [403, 429, 500]) {
    stubGithub(status, { message: "API rate limit exceeded" });
    await expect(fetchBuildProof(repository, hash)).rejects.toMatchObject({
      name: "UpstreamError",
      status,
    });
  }
  stubGithub(422, { message: "Validation Failed" });
  await expect(fetchBuildProof(repository, hash)).rejects.toThrow(
    UpstreamError,
  );
  stubGithub(200, {});
  await expect(fetchBuildProof(repository, hash)).rejects.toThrow(
    UpstreamError,
  );
});
