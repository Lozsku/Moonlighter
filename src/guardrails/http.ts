import { HttpError, isTransient, withRetry } from "./retry.js";
import type { RetryOptions } from "./retry.js";

export interface HttpOptions {
  fetch?: typeof fetch;
  retry?: Partial<RetryOptions>;
  timeoutMs?: number;
}

export interface HttpCall {
  /** Names the service in error messages, for example "Sonar". */
  label: string;
  base: string;
  path: string;
  query?: URLSearchParams;
  init: RequestInit;
}

const DEFAULT_TIMEOUT_MS = 30000;

function retryAfterMs(res: Response): number | undefined {
  const header = res.headers.get("Retry-After");
  const seconds = Number(header);
  return header !== null && Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

async function once(opts: HttpOptions, call: HttpCall): Promise<Response> {
  const fetchFn = opts.fetch ?? fetch;
  const url = `${call.base}${call.path}${call.query ? `?${call.query.toString()}` : ""}`;
  const res = await fetchFn(url, { ...call.init, signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) });
  if (res.ok) return res;
  const retryMs = retryAfterMs(res);
  // The message and url never carry the query string or headers, so no token can leak.
  throw new HttpError(`${call.label} request failed: HTTP ${res.status} for ${call.path}`, {
    status: res.status,
    url: `${call.base}${call.path}`,
    ...(retryMs === undefined ? {} : { retryAfterMs: retryMs }),
  });
}

/** One HTTP call with backoff on transient failures (429, 5xx, network errors, timeouts). */
export function fetchOk(opts: HttpOptions, call: HttpCall): Promise<Response> {
  const retry: RetryOptions = { retries: 3, baseDelayMs: 500, maxDelayMs: 10000, isRetryable: isTransient, ...opts.retry };
  return withRetry(() => once(opts, call), retry);
}
