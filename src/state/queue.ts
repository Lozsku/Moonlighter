import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "./db.js";
import { JOB_STATUSES, JOB_STEPS } from "./types.js";
import type { Job, JobStatus, JobStep, NewJob } from "./types.js";

type Clock = () => Date;
const defaultNow: Clock = () => new Date();

interface JobRow {
  id: number;
  run_id: string;
  issue_key: string;
  rule: string;
  file: string;
  line: number | null;
  severity: string;
  effort: number | null;
  rank: number;
  message: string;
  status: JobStatus;
  step: JobStep | null;
  step_started_at: string | null;
  attempts: number;
  results: string;
  branch: string | null;
  pr_url: string | null;
  explanation: string | null;
  last_reason: string | null;
  created_at: string;
  updated_at: string;
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    runId: row.run_id,
    issueKey: row.issue_key,
    rule: row.rule,
    file: row.file,
    line: row.line,
    severity: row.severity,
    effort: row.effort,
    rank: row.rank,
    message: row.message,
    status: row.status,
    step: row.step,
    stepStartedAt: row.step_started_at,
    attempts: row.attempts,
    results: JSON.parse(row.results) as Record<string, unknown>,
    branch: row.branch,
    prUrl: row.pr_url,
    explanation: row.explanation,
    lastReason: row.last_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getJob(db: DatabaseSync, id: number): Job | null {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as unknown as JobRow | undefined;
  return row ? toJob(row) : null;
}

function requireJob(db: DatabaseSync, id: number): Job {
  const job = getJob(db, id);
  if (!job) throw new Error(`Job not found: ${id}`);
  return job;
}

function requireByKey(db: DatabaseSync, issueKey: string): Job {
  const row = db.prepare("SELECT * FROM jobs WHERE issue_key = ?").get(issueKey) as unknown as JobRow;
  return toJob(row);
}

function insertJob(
  db: DatabaseSync,
  runId: string,
  job: NewJob,
  status: JobStatus,
  step: JobStep | null,
  reason: string | null,
  sql: string,
  now: Clock,
): Job {
  const ts = now().toISOString();
  db.prepare(sql).run(
    runId,
    job.issueKey,
    job.rule,
    job.file,
    job.line,
    job.severity,
    job.effort,
    job.rank,
    job.message,
    status,
    step,
    reason,
    ts,
    ts,
  );
  return requireByKey(db, job.issueKey);
}

const ENQUEUE_SQL = `INSERT INTO jobs (run_id, issue_key, rule, file, line, severity, effort, rank, message,
       status, step, last_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(issue_key) DO UPDATE SET
       rank = excluded.rank, message = excluded.message, updated_at = excluded.updated_at
     WHERE jobs.status = 'queued'`;

const SKIP_SQL = `INSERT INTO jobs (run_id, issue_key, rule, file, line, severity, effort, rank, message,
       status, step, last_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(issue_key) DO UPDATE SET
       status = 'skipped', step = NULL, step_started_at = NULL,
       last_reason = excluded.last_reason, updated_at = excluded.updated_at
     WHERE jobs.status = 'queued'`;

export function enqueue(db: DatabaseSync, runId: string, job: NewJob, now: Clock = defaultNow): Job {
  return withTransaction(db, () =>
    insertJob(
      db,
      runId,
      job,
      "queued",
      "fix",
      null,
      ENQUEUE_SQL,
      now,
    ),
  );
}

export function skip(db: DatabaseSync, runId: string, job: NewJob, reason: string, now: Clock = defaultNow): Job {
  return withTransaction(db, () =>
    insertJob(
      db,
      runId,
      job,
      "skipped",
      null,
      reason,
      SKIP_SQL,
      now,
    ),
  );
}

export function nextJob(db: DatabaseSync): Job | null {
  const row = db
    .prepare(
      `SELECT * FROM jobs WHERE status IN ('in_progress', 'queued')
       ORDER BY (status = 'in_progress') DESC, rank DESC, id ASC LIMIT 1`,
    )
    .get() as unknown as JobRow | undefined;
  return row ? toJob(row) : null;
}

function requireStep(job: Job, step: JobStep): void {
  if (job.step !== step) {
    throw new Error(`Job ${job.id} is at step ${job.step ?? "none"}, not ${step}`);
  }
}

export function beginStep(db: DatabaseSync, jobId: number, step: JobStep, now: Clock = defaultNow): Job {
  return withTransaction(db, () => {
    const job = requireJob(db, jobId);
    if (job.status !== "queued" && job.status !== "in_progress") {
      throw new Error(`Cannot begin step on job ${jobId} with status ${job.status}`);
    }
    requireStep(job, step);
    const ts = now().toISOString();
    db.prepare("UPDATE jobs SET status = 'in_progress', step_started_at = ?, updated_at = ? WHERE id = ?").run(
      ts,
      ts,
      jobId,
    );
    return requireJob(db, jobId);
  });
}

function nextStep(step: JobStep): JobStep | null {
  return JOB_STEPS[JOB_STEPS.indexOf(step) + 1] ?? null;
}

export function completeStep(
  db: DatabaseSync,
  jobId: number,
  step: JobStep,
  result: unknown,
  now: Clock = defaultNow,
): Job {
  return withTransaction(db, () => {
    const job = requireJob(db, jobId);
    requireStep(job, step);
    if (job.status !== "in_progress" || job.stepStartedAt === null) {
      throw new Error(`Step ${step} of job ${jobId} was not begun`);
    }
    const results = JSON.stringify({ ...job.results, [step]: result ?? null });
    const next = nextStep(step);
    db.prepare(
      "UPDATE jobs SET results = ?, step = ?, status = ?, step_started_at = NULL, updated_at = ? WHERE id = ?",
    ).run(results, next, next ? "in_progress" : "done", now().toISOString(), jobId);
    return requireJob(db, jobId);
  });
}

export function sendBackToFix(db: DatabaseSync, jobId: number, reason: string, now: Clock = defaultNow): Job {
  return withTransaction(db, () => {
    const job = requireJob(db, jobId);
    requireStep(job, "decide");
    db.prepare(
      `UPDATE jobs SET attempts = attempts + 1, last_reason = ?, step = 'fix', status = 'in_progress',
         step_started_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(reason, now().toISOString(), jobId);
    return requireJob(db, jobId);
  });
}

export function finishJob(
  db: DatabaseSync,
  jobId: number,
  status: "needs_human" | "failed" | "skipped",
  reason: string,
  now: Clock = defaultNow,
): Job {
  return withTransaction(db, () => {
    requireJob(db, jobId);
    db.prepare(
      "UPDATE jobs SET status = ?, last_reason = ?, step = NULL, step_started_at = NULL, updated_at = ? WHERE id = ?",
    ).run(status, reason, now().toISOString(), jobId);
    return requireJob(db, jobId);
  });
}

/** Gives every failed job another chance: back to the fix step. Keeps attempts, results and last_reason. */
export function requeueFailed(db: DatabaseSync, now: Clock = defaultNow): number {
  const res = db
    .prepare("UPDATE jobs SET status = 'queued', step = 'fix', step_started_at = NULL, updated_at = ? WHERE status = 'failed'")
    .run(now().toISOString());
  return Number(res.changes);
}

/** The run that picks a job up becomes its owner, so usage and the report credit the run doing the work. */
export function claimJob(db: DatabaseSync, jobId: number, runId: string): void {
  db.prepare("UPDATE jobs SET run_id = ? WHERE id = ?").run(runId, jobId);
}

export function setJobFields(
  db: DatabaseSync,
  jobId: number,
  fields: Partial<{ branch: string; prUrl: string; explanation: string }>,
  now: Clock = defaultNow,
): Job {
  return withTransaction(db, () => {
    requireJob(db, jobId);
    db.prepare(
      `UPDATE jobs SET branch = COALESCE(?, branch), pr_url = COALESCE(?, pr_url),
         explanation = COALESCE(?, explanation), updated_at = ? WHERE id = ?`,
    ).run(fields.branch ?? null, fields.prUrl ?? null, fields.explanation ?? null, now().toISOString(), jobId);
    return requireJob(db, jobId);
  });
}

export function listJobs(db: DatabaseSync, filter: { status?: JobStatus } = {}): Job[] {
  const rows = filter.status
    ? db.prepare("SELECT * FROM jobs WHERE status = ? ORDER BY id").all(filter.status)
    : db.prepare("SELECT * FROM jobs ORDER BY id").all();
  return (rows as unknown as JobRow[]).map(toJob);
}

export function countByStatus(db: DatabaseSync): Record<JobStatus, number> {
  const counts = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
  const rows = db.prepare("SELECT status, COUNT(*) AS n FROM jobs GROUP BY status").all() as unknown as {
    status: JobStatus;
    n: number;
  }[];
  for (const row of rows) counts[row.status] = row.n;
  return counts;
}
