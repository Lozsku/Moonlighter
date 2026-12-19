export class HttpError extends Error {
  readonly status: number;
  readonly url: string;
  readonly retryAfterMs?: number;

  constructor(message: string, opts: { status: number; url: string; retryAfterMs?: number }) {
    super(message);
    this.name = "HttpError";
    this.status = opts.status;
    this.url = opts.url;
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

/** A failure that is safe to rerun later (for example Tirion exit code 75 or a timeout). */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  isRetryable: (err: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, err: unknown, delayMs: number) => void;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function isTransient(err: unknown): boolean {
  if (err instanceof TransientError) return true;
  if (err instanceof HttpError) return err.status === 429 || err.status >= 500;
  if (err instanceof TypeError) return true;
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
}

function retryAfterOf(err: unknown): number {
  const value = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Exponential backoff with full jitter, capped at maxDelayMs, never shorter than retryAfterMs. */
function backoffDelay(attempt: number, err: unknown, opts: RetryOptions): number {
  const ceiling = Math.min(opts.maxDelayMs, opts.baseDelayMs * 2 ** (attempt - 1));
  return Math.max(Math.random() * ceiling, retryAfterOf(err));
}

/** Runs fn, retrying up to `retries` extra times while isRetryable(err) holds. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? realSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt > opts.retries || !opts.isRetryable(err)) throw err;
      const delayMs = backoffDelay(attempt, err, opts);
      opts.onRetry?.(attempt, err, delayMs);
      await sleep(delayMs);
    }
  }
}
