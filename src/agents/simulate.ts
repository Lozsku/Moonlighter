import type { DatabaseSync } from "node:sqlite";
import type { RunLog } from "../log/runlog.js";
import { abortableSleep } from "../runner/cooldown.js";
import type { Sleep } from "../runner/cooldown.js";
import type { StepContext, StepHandlers, StepOutcome } from "../runner/types.js";
import { enqueue } from "../state/queue.js";
import { getRun, setGate } from "../state/runs.js";
import { JOB_STEPS } from "../state/types.js";
import type { JobStep, NewJob } from "../state/types.js";

export const SIMULATED_JOBS = 5;
export const DEFAULT_STEP_MS = 1500;

const fakeJob = (n: number): NewJob => ({
  issueKey: `SIM-${n}`,
  rule: "sim:S100",
  file: `src/fake${n}.ts`,
  line: n,
  severity: "MEDIUM",
  effort: 5,
  rank: 100 - n,
  message: `Simulated issue ${n}`,
});

/** Deterministic, harmless results per step; the same shape the real handlers produce. */
function fakeResult(step: JobStep, ctx: StepContext): unknown {
  const branch = `moonlighter/sim-${ctx.job.id}`;
  switch (step) {
    case "fix":
      return { branch, commit: `sim${ctx.job.id}`, files: [ctx.job.file], linesChanged: 3, tirionSession: null, tirionTokens: 0, explanationSource: "fallback" };
    case "test":
      return { passed: true, exitCode: 0, outputTail: "simulated: all tests passed" };
    case "scan":
      return { ceTaskId: "SIM", rule: ctx.job.rule, path: ctx.job.file, targetStillPresent: false, newIssues: [], afterCount: 0, baselineCount: 1 };
    case "decide":
      return { accepted: true, reason: "simulated" };
    case "open_pr":
      return { dryRun: true, branch, title: `Simulated fix for ${ctx.job.issueKey}`, body: "simulated" };
  }
}

export interface SimulateOptions {
  stepMs: number;
  sleep?: Sleep;
  signal?: AbortSignal;
}

/** Handlers that wait `stepMs`, then advance with a fake result. No network, no child process. */
export function simulateHandlers(opts: SimulateOptions): StepHandlers {
  const sleep = opts.sleep ?? abortableSleep;
  const handler = (step: JobStep) => async (ctx: StepContext): Promise<StepOutcome> => {
    await sleep(opts.stepMs, opts.signal);
    return { kind: "advance", result: fakeResult(step, ctx) };
  };
  return Object.fromEntries(JOB_STEPS.map((step) => [step, handler(step)])) as StepHandlers;
}

/** Queues the fake jobs. Enqueue is idempotent, so a second scout changes nothing. */
export async function simulateScout(deps: { db: DatabaseSync; runId: string; log: RunLog }): Promise<number> {
  const base = { agent: "scout", jobId: null, step: "scan_issues" };
  await deps.log.time(base, () => {
    for (let n = 1; n <= SIMULATED_JOBS; n++) enqueue(deps.db, deps.runId, fakeJob(n));
    if (getRun(deps.db, deps.runId)?.gateBefore == null) setGate(deps.db, deps.runId, "before", "OK");
    return Promise.resolve();
  });
  deps.log.write({ ...base, outcome: "ok", durationMs: null, detail: { found: SIMULATED_JOBS, simulated: true } });
  return SIMULATED_JOBS;
}
