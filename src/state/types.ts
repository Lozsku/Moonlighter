export type JobStatus = "queued" | "in_progress" | "done" | "needs_human" | "skipped" | "failed";
export type JobStep = "fix" | "test" | "scan" | "decide" | "open_pr";
export const JOB_STEPS: readonly JobStep[] = ["fix", "test", "scan", "decide", "open_pr"];
export type RunStatus = "running" | "finished" | "stopped";

export const JOB_STATUSES: readonly JobStatus[] = [
  "queued",
  "in_progress",
  "done",
  "needs_human",
  "skipped",
  "failed",
];

export interface Run {
  id: string;
  startedAt: string;
  endedAt: string | null;
  status: RunStatus;
  restarts: number;
  stopReason: string | null;
  gateBefore: string | null;
  gateAfter: string | null;
  tokens: number;
  costUsd: number;
  heartbeatAt: string | null;
  pauses: number;
  pausedMs: number;
}

export interface NewJob {
  issueKey: string;
  rule: string;
  file: string;
  line: number | null;
  severity: string;
  effort: number | null;
  rank: number;
  message: string;
}

export interface Job extends NewJob {
  id: number;
  runId: string;
  status: JobStatus;
  step: JobStep | null;
  stepStartedAt: string | null;
  attempts: number;
  results: Record<string, unknown>;
  branch: string | null;
  prUrl: string | null;
  explanation: string | null;
  lastReason: string | null;
  createdAt: string;
  updatedAt: string;
}
