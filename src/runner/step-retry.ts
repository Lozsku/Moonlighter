import { isTransient, withRetry } from "../guardrails/retry.js";
import type { RetryOptions } from "../guardrails/retry.js";
import type { StepContext, StepHandlers } from "./types.js";

const DEFAULTS: RetryOptions = { retries: 2, baseDelayMs: 1000, maxDelayMs: 15000, isRetryable: isTransient };

/** Wraps every handler so a transient error is retried (with backoff) before the runner fails the job. */
export function withStepRetry(handlers: StepHandlers, opts: Partial<RetryOptions> = {}): StepHandlers {
  const wrap = (step: string, handler: StepHandlers[keyof StepHandlers]) => (ctx: StepContext) =>
    withRetry(() => handler(ctx), {
      ...DEFAULTS,
      ...opts,
      onRetry: (attempt, err, delayMs) => {
        ctx.log.write({
          agent: "runner",
          jobId: ctx.job.id,
          step,
          outcome: "transient_retry",
          durationMs: null,
          detail: { attempt, delayMs: Math.round(delayMs), error: err instanceof Error ? err.message : String(err) },
        });
      },
    });
  const entries = Object.entries(handlers).map(([step, handler]) => [step, wrap(step, handler)]);
  return Object.fromEntries(entries) as StepHandlers;
}
