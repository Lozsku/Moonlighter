import type { RunLog } from "../log/runlog.js";
import type { Job, JobStep } from "../state/types.js";

export type StepOutcome =
  | { kind: "advance"; result: unknown }
  /** Only valid from step "decide": the Verifier rejected the fix, so go back to "fix". */
  | { kind: "retry"; reason: string }
  | { kind: "finish"; status: "needs_human" | "skipped" | "failed"; reason: string };

export interface StepContext {
  /** The run doing the work now. It can differ from job.runId, which is the run that first queued the job. */
  runId: string;
  job: Job;
  attempt: number;
  lastReason: string | null;
  log: RunLog;
}

export type StepHandlers = Record<JobStep, (ctx: StepContext) => Promise<StepOutcome>>;

export interface PauseRequest {
  reason: string;
  resumeAt: Date | undefined;
}

export interface QueueResult {
  processed: number;
  /** Jobs that ended "done" in this call. */
  done: number;
  stopReason: string | null;
  /** Set when the queue stopped for a reason a cool-down may cure. */
  pause?: PauseRequest;
}

export interface RunnerOptions {
  /** The run doing the work: it claims every job it picks up. */
  runId?: string;
  maxAttemptsPerIssue: number;
  maxJobs?: number;
  /** Stop the queue after this many jobs in a row end "failed". Default: no limit. */
  maxConsecutiveFailures?: number;
  /** Returns a stop reason (for example "budget exhausted"), or null to keep going. */
  shouldStop?: () => string | null;
  /** Awaited before each job is claimed (for pacing); shouldStop is checked again afterwards. */
  beforeJob?: () => Promise<void>;
}
