import type { DatabaseSync } from "node:sqlite";
import type { RunLog } from "../log/runlog.js";
import { beginStep, completeStep, finishJob, getJob, nextJob, sendBackToFix } from "../state/queue.js";
import type { Job, JobStep } from "../state/types.js";
import type { RunnerOptions, StepHandlers, StepOutcome } from "./types.js";

const AGENT_FOR_STEP: Record<JobStep, string> = {
  fix: "fixer",
  test: "verifier",
  scan: "verifier",
  decide: "verifier",
  open_pr: "fixer",
};

type Outcome<K extends StepOutcome["kind"]> = Extract<StepOutcome, { kind: K }>;

function isActive(job: Job): boolean {
  return job.step !== null && (job.status === "queued" || job.status === "in_progress");
}

function logEvent(log: RunLog, jobId: number | null, step: string, outcome: string, detail?: Record<string, unknown>) {
  return log.write({ agent: "runner", jobId, step, outcome, durationMs: null, ...(detail ? { detail } : {}) });
}

/**
 * Handlers MUST be idempotent. If the process died inside a step (stepStartedAt is
 * still set), that step is run again from the start on resume.
 */
function noteResume(log: RunLog, job: Job): void {
  if (job.stepStartedAt === null || job.step === null) return;
  logEvent(log, job.id, job.step, "resumed", { interruptedStep: job.step, startedAt: job.stepStartedAt });
}

function applyRetry(db: DatabaseSync, log: RunLog, job: Job, outcome: Outcome<"retry">, opts: RunnerOptions): Job {
  if (job.step !== "decide") throw new Error(`retry is only valid from step "decide", not "${job.step}"`);
  logEvent(log, job.id, "decide", "rejected", { reason: outcome.reason });
  if (job.attempts + 1 >= opts.maxAttemptsPerIssue) {
    return finishJob(db, job.id, "needs_human", `rejected twice: ${outcome.reason}`);
  }
  return sendBackToFix(db, job.id, outcome.reason);
}

function applyOutcome(
  db: DatabaseSync,
  log: RunLog,
  job: Job,
  step: JobStep,
  outcome: StepOutcome,
  opts: RunnerOptions,
): Job {
  switch (outcome.kind) {
    case "advance":
      return completeStep(db, job.id, step, outcome.result);
    case "retry":
      return applyRetry(db, log, job, outcome, opts);
    case "finish":
      return finishJob(db, job.id, outcome.status, outcome.reason);
  }
}

async function runStep(
  db: DatabaseSync,
  log: RunLog,
  job: Job,
  handlers: StepHandlers,
  opts: RunnerOptions,
): Promise<Job> {
  const step = job.step as JobStep;
  const begun = beginStep(db, job.id, step);
  const ctx = { job: begun, attempt: begun.attempts, lastReason: begun.lastReason, log };
  const outcome = await log.time({ agent: AGENT_FOR_STEP[step], jobId: job.id, step }, () => handlers[step](ctx));
  return applyOutcome(db, log, begun, step, outcome, opts);
}

export async function runJob(
  db: DatabaseSync,
  log: RunLog,
  jobId: number,
  handlers: StepHandlers,
  opts: RunnerOptions,
): Promise<Job> {
  let job = getJob(db, jobId);
  if (!job) throw new Error(`Job not found: ${jobId}`);
  noteResume(log, job);
  try {
    while (isActive(job)) job = await runStep(db, log, job, handlers, opts);
    return job;
  } catch (err) {
    return finishJob(db, jobId, "failed", err instanceof Error ? err.message : String(err));
  }
}

function stopReason(opts: RunnerOptions, doneCount: number): string | null {
  if (opts.maxJobs !== undefined && doneCount >= opts.maxJobs) return "max jobs reached";
  return opts.shouldStop?.() ?? null;
}

export async function runQueue(
  db: DatabaseSync,
  log: RunLog,
  handlers: StepHandlers,
  opts: RunnerOptions,
): Promise<{ processed: number; stopReason: string | null }> {
  let processed = 0;
  let doneCount = 0;
  let failedInARow = 0;
  for (let job = nextJob(db); job; job = nextJob(db)) {
    const reason = stopReason(opts, doneCount);
    if (reason) {
      logEvent(log, null, "queue", "stopped", { reason });
      return { processed, stopReason: reason };
    }
    const final = await runJob(db, log, job.id, handlers, opts);
    processed++;
    if (final.status === "done") doneCount++;
    failedInARow = final.status === "failed" ? failedInARow + 1 : 0;
    if (opts.maxConsecutiveFailures !== undefined && failedInARow >= opts.maxConsecutiveFailures) {
      const last = (final.lastReason ?? "unknown error").slice(0, 200);
      const reason = `circuit breaker: ${failedInARow} jobs failed in a row; last error: ${last}`;
      logEvent(log, null, "queue", "stopped", { reason });
      return { processed, stopReason: reason };
    }
  }
  return { processed, stopReason: null };
}
