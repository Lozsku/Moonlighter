import type { RunLog } from "../log/runlog.js";
import type { Job, JobStep } from "../state/types.js";

export type StepOutcome =
  | { kind: "advance"; result: unknown }
  /** Only valid from step "decide": the Verifier rejected the fix, so go back to "fix". */
  | { kind: "retry"; reason: string }
  | { kind: "finish"; status: "needs_human" | "skipped" | "failed"; reason: string };

export interface StepContext {
  job: Job;
  attempt: number;
  lastReason: string | null;
  log: RunLog;
}

export type StepHandlers = Record<JobStep, (ctx: StepContext) => Promise<StepOutcome>>;

export interface RunnerOptions {
  maxAttemptsPerIssue: number;
  maxJobs?: number;
  /** Stop the queue after this many jobs in a row end "failed". Default: no limit. */
  maxConsecutiveFailures?: number;
  /** Returns a stop reason (for example "budget exhausted"), or null to keep going. */
  shouldStop?: () => string | null;
}
