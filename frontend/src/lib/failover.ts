import { recordClockSample } from "@/lib/clock";

export class UpstreamError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
  }
}

export interface JsonFetchResult<T> {
  status: number;
  ok: boolean;
  body: T;
}

export const PER_ATTEMPT_TIMEOUT_MS = 10_000;

/** Ends a request on the caller's signal or after the timeout. */
export function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

const lastHealthy = new Map<string, number>();

export function resetFailoverState() {
  lastHealthy.clear();
}

function isRetriableStatus(status: number) {
  // 401/403 from keyless public providers means provider misconfig, not data
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

/**
 * Fetches and parses JSON from the first responsive base URL, rotating on
 * network errors, per-attempt timeouts, unparseable bodies, 401/403/429,
 * and 5xx. Other statuses (incl. 404) are real answers and are returned
 * with their body. Later calls start from the last URL that worked.
 * `refuse` names the error of a 200 body that is no answer, which rotates too.
 * Retrying POSTs is safe while every method is read-only; guard
 * sendTransaction before it ever goes through this path.
 */
export async function fetchJsonWithFailover<T>(
  baseUrls: string[],
  path: string,
  init?: RequestInit,
  signal?: AbortSignal,
  refuse?: (body: T) => Error | undefined,
): Promise<JsonFetchResult<T>> {
  const key = baseUrls.join();
  const start = lastHealthy.get(key) ?? 0;
  let lastError: unknown;

  for (let attempt = 0; attempt < baseUrls.length; attempt++) {
    const index = (start + attempt) % baseUrls.length;
    try {
      const requestStarted = Date.now();
      const response = await fetch(baseUrls[index] + path, {
        ...init,
        signal: withTimeout(signal, PER_ATTEMPT_TIMEOUT_MS),
      });
      if (isRetriableStatus(response.status)) {
        lastError = new UpstreamError(
          `${baseUrls[index]} responded ${response.status}`,
          response.status,
        );
        await response.body?.cancel();
        continue;
      }
      const latency = Date.now() - requestStarted;
      const body = (await response.json()) as T;
      const refusal = response.ok ? refuse?.(body) : undefined;
      if (refusal !== undefined) {
        lastError = refusal;
        continue;
      }
      // only providers whose answer we accept get to steer the clock
      const serverDate = response.headers.get("date");
      if (serverDate) {
        recordClockSample(serverDate, latency);
      }
      lastHealthy.set(key, index);
      return { status: response.status, ok: response.ok, body };
    } catch (error) {
      if (signal?.aborted) {
        throw error; // the caller cancelled; rotating would waste requests
      }
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new UpstreamError("all upstream providers failed");
}
