import { describe, expect, it } from "vitest";
import { HttpError, isTransient, withRetry } from "../../src/guardrails/retry.js";

const base = { retries: 3, baseDelayMs: 100, maxDelayMs: 1000, isRetryable: isTransient };
const err = (status: number, retryAfterMs?: number) =>
  new HttpError("x", { status, url: "u", ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });

function fake() {
  const delays: number[] = [];
  return { delays, sleep: async (ms: number) => void delays.push(ms) };
}

describe("withRetry", () => {
  it("succeeds after 2 transient failures", async () => {
    const { delays, sleep } = fake();
    let n = 0;
    const result = await withRetry(async () => {
      if (++n < 3) throw err(503);
      return "ok";
    }, { ...base, sleep });
    expect(result).toBe("ok");
    expect(delays).toHaveLength(2);
    expect(delays[0]).toBeLessThanOrEqual(100);
    expect(delays[1]).toBeLessThanOrEqual(200);
  });

  it("does not retry a 400", async () => {
    const { delays, sleep } = fake();
    let n = 0;
    await expect(withRetry(async () => { n++; throw err(400); }, { ...base, sleep })).rejects.toThrow("x");
    expect(n).toBe(1);
    expect(delays).toEqual([]);
  });

  it("waits at least retryAfterMs", async () => {
    const { delays, sleep } = fake();
    let n = 0;
    const seen: number[] = [];
    await withRetry(async () => {
      if (++n < 2) throw err(429, 5000);
      return 1;
    }, { ...base, sleep, onRetry: (_a, _e, d) => seen.push(d) });
    expect(delays[0]).toBeGreaterThanOrEqual(5000);
    expect(seen).toEqual(delays);
  });

  it("gives up after `retries` retries and throws the last error", async () => {
    const { delays, sleep } = fake();
    let n = 0;
    await expect(withRetry(async () => { throw err(500 + ++n); }, { ...base, retries: 2, sleep })).rejects.toMatchObject({ status: 503 });
    expect(n).toBe(3);
    expect(delays).toHaveLength(2);
  });

  it("caps delay at maxDelayMs", async () => {
    const { delays, sleep } = fake();
    await expect(withRetry(async () => { throw err(500); }, { ...base, retries: 10, maxDelayMs: 150, sleep })).rejects.toThrow();
    expect(Math.max(...delays)).toBeLessThanOrEqual(150);
  });

  it("retries a TimeoutError", async () => {
    const { delays, sleep } = fake();
    let n = 0;
    const r = await withRetry(async () => {
      if (++n < 2) throw new DOMException("timed out", "TimeoutError");
      return "ok";
    }, { ...base, sleep });
    expect(r).toBe("ok");
    expect(delays).toHaveLength(1);
  });

  it("uses the real sleep by default", async () => {
    let n = 0;
    const r = await withRetry(async () => { if (++n < 2) throw err(500); return n; }, { ...base, baseDelayMs: 1, maxDelayMs: 1 });
    expect(r).toBe(2);
  });
});

describe("isTransient", () => {
  it("classifies errors", () => {
    expect(isTransient(err(429))).toBe(true);
    expect(isTransient(err(502))).toBe(true);
    expect(isTransient(err(404))).toBe(false);
    expect(isTransient(err(401))).toBe(false);
    expect(isTransient(new TypeError("fetch failed"))).toBe(true);
    const abort = new Error("t");
    abort.name = "AbortError";
    expect(isTransient(abort)).toBe(true);
    expect(isTransient(new DOMException("timed out", "TimeoutError"))).toBe(true);
    expect(isTransient(new DOMException("aborted", "AbortError"))).toBe(true);
    expect(isTransient(new Error("other"))).toBe(false);
    expect(isTransient("str")).toBe(false);
  });
});
