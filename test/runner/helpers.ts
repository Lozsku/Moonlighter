import { closeSync, fsyncSync, openSync, writeSync } from "node:fs";
import type { JobStep } from "../../src/state/types.js";
import { JOB_STEPS } from "../../src/state/types.js";
import type { StepContext, StepHandlers, StepOutcome } from "../../src/runner/types.js";

export type Handler = (ctx: StepContext) => Promise<StepOutcome>;

export const advance = (result: unknown = null): Promise<StepOutcome> =>
  Promise.resolve({ kind: "advance", result });

/** Handlers that advance with the step name as the result, with per-step overrides. */
export function makeHandlers(over: Partial<StepHandlers> = {}, calls: string[] = []): StepHandlers {
  const entries = JOB_STEPS.map((step): [JobStep, Handler] => [
    step,
    over[step] ??
      ((ctx) => {
        calls.push(`${ctx.job.issueKey}:${step}`);
        return advance(`${step}-result`);
      }),
  ]);
  return Object.fromEntries(entries) as StepHandlers;
}

export function appendDurable(file: string, line: string): void {
  const fd = openSync(file, "a");
  try {
    writeSync(fd, `${line}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
