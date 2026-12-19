import { describe, expect, it } from "vitest";
import { HttpError, TransientError } from "../../src/guardrails/retry.js";
import { withStepRetry } from "../../src/runner/step-retry.js";
import type { StepContext } from "../../src/runner/types.js";
import { makeHandlers } from "./helpers.js";

const entries: unknown[] = [];
const ctx = { job: { id: 1 }, attempt: 0, lastReason: null, log: { write: (e: unknown) => entries.push(e) } } as unknown as StepContext;
const fast = { sleep: async () => {} };

describe("withStepRetry", () => {
  it("retries a transient error once and then succeeds, logging the retry", async () => {
    let n = 0;
    const handlers = withStepRetry(makeHandlers({ scan: async () => { if (++n === 1) throw new TransientError("blip"); return { kind: "advance", result: 1 }; } }), fast);
    expect(await handlers.scan(ctx)).toEqual({ kind: "advance", result: 1 });
    expect(n).toBe(2);
    expect(entries).toHaveLength(1);
  });

  it("gives up after 2 retries", async () => {
    let n = 0;
    const handlers = withStepRetry(makeHandlers({ fix: async () => { n++; throw new HttpError("x", { status: 503, url: "u" }); } }), fast);
    await expect(handlers.fix(ctx)).rejects.toThrow("x");
    expect(n).toBe(3);
  });

  it("does not retry a non-transient error", async () => {
    let n = 0;
    const handlers = withStepRetry(makeHandlers({ test: async () => { n++; throw new Error("bug"); } }), fast);
    await expect(handlers.test(ctx)).rejects.toThrow("bug");
    expect(n).toBe(1);
  });
});
