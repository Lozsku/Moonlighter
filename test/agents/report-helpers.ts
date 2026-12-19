import { join } from "node:path";
import type { Config } from "../../src/config.js";
import { RunLog } from "../../src/log/runlog.js";
import { HOTSPOT_REASON } from "../../src/agents/scout.js";
import { beginStep, completeStep, enqueue, finishJob, sendBackToFix, setJobFields, skip } from "../../src/state/queue.js";
import { addUsage, finishRun, setGate, startOrResumeRun } from "../../src/state/runs.js";
import { JOB_STEPS } from "../../src/state/types.js";
import type { JobStep } from "../../src/state/types.js";
import { newJob } from "../state/helpers.js";
import type { Ctx } from "../state/helpers.js";

export const at = (iso: string) => () => new Date(iso);

export function reportConfig(over: Partial<Config> = {}): Config {
  return {
    target: { workDir: "x", githubRepo: "own/repo", baseBranch: "main", setupCommand: "", testCommand: "true", sonarProjectKey: "Proj", sonarHost: "https://sonarcloud.io" },
    tirion: { command: "tirion", timeoutSeconds: 30, limitPatterns: [] },
    limits: { maxFixesPerNight: 5, maxAttemptsPerIssue: 2, maxDiffLines: 60, maxEffortMinutes: 30, budgetUsd: 5, budgetTokens: 1_000_000, maxTokensPerAgentCall: 5000, maxConsecutiveFailures: 1, maxCooldowns: 0, cooldownMinutes: 1, idlePollMinutes: 1 },
    scout: { denyRules: [], allowRules: [], skipSecurity: true },
    model: { id: "bogus:none" },
    dryRun: true,
    paths: { stateDb: "unused", logDir: "unused" },
    heartbeatSeconds: 3600,
    sonarToken: "T",
    sonarOrganization: "org",
    ...over,
  } as Config;
}

function advanceAll(ctx: Ctx, id: number, now: () => Date, results: Partial<Record<JobStep, unknown>> = {}): void {
  for (const step of JOB_STEPS) {
    beginStep(ctx.db, id, step, now);
    completeStep(ctx.db, id, step, results[step] ?? null, now);
  }
}

function rejectOnce(ctx: Ctx, id: number, now: () => Date): void {
  for (const step of ["fix", "test", "scan"] as const) {
    beginStep(ctx.db, id, step, now);
    completeStep(ctx.db, id, step, null, now);
  }
  sendBackToFix(ctx.db, id, "new issue introduced", now);
}

const WINDOW = { start: "2026-12-20T23:00:00.000Z", end: "2026-12-21T06:12:00.000Z" };

/** A night with: 2 fixed (one PR, one dry run accepted on the 2nd attempt), 1 needs human, 1 failed, 3 skipped, 2 queued. */
export function buildFixture(ctx: Ctx, opts: { gateAfter?: string | null } = {}): { runId: string; logPath: string } {
  const old = startOrResumeRun(ctx.db, at("2026-12-10T01:00:00.000Z")).run;
  const oldJob = enqueue(ctx.db, old.id, newJob("OLD"), at("2026-12-10T01:01:00.000Z"));
  advanceAll(ctx, oldJob.id, at("2026-12-10T01:02:00.000Z"));
  finishRun(ctx.db, old.id, "finished", null, at("2026-12-10T02:00:00.000Z"));

  const { run } = startOrResumeRun(ctx.db, at(WINDOW.start));
  const now = at("2026-12-21T01:00:00.000Z");
  const job = (key: string, over = {}) => enqueue(ctx.db, run.id, newJob(key, 5, over), now);

  const a = job("A1", { rule: "ts:S1128", file: "src/a.ts", line: 3 });
  advanceAll(ctx, a.id, now, { open_pr: { prUrl: "https://github.com/own/repo/pull/12" } });
  setJobFields(ctx.db, a.id, { prUrl: "https://github.com/own/repo/pull/12", branch: "moonlighter/A1", explanation: "Removed the unused import." }, now);

  const b = job("B2", { rule: "ts:S4144", file: "src/b.ts", line: 40 });
  rejectOnce(ctx, b.id, now);
  advanceAll(ctx, b.id, now, { open_pr: { dryRun: true, branch: "moonlighter/B2" } });
  setJobFields(ctx.db, b.id, { explanation: "Extracted a helper." }, now);

  finishJob(ctx.db, job("C3", { rule: "ts:S3776", file: "src/c.ts", line: 8 }).id, "needs_human", "rejected twice: new issue introduced", now);
  finishJob(ctx.db, job("D4", { rule: "ts:S1481", file: "src/d.ts", line: 2 }).id, "failed", "Tirion failed: timed out", now);
  for (const key of ["E5", "F6"]) skip(ctx.db, run.id, newJob(key, 0, { rule: "python:S1135" }), "rule on deny list: python:S1135", now);
  skip(ctx.db, run.id, newJob("G7", 0, { rule: "typescript:S5332", file: "src/h.ts", line: 9 }), HOTSPOT_REASON, now);
  job("H8");
  job("I9");

  const logPath = join(ctx.dir, `${run.id}.jsonl`);
  writeLog(logPath, run.id);
  startOrResumeRun(ctx.db, at("2026-12-20T23:40:10.000Z"));
  setGate(ctx.db, run.id, "before", "ERROR");
  if (opts.gateAfter !== null) setGate(ctx.db, run.id, "after", opts.gateAfter ?? "OK");
  addUsage(ctx.db, run.id, 1234, 0.42);
  finishRun(ctx.db, run.id, "finished", null, at(WINDOW.end));
  return { runId: run.id, logPath };
}

/** 5 heartbeats two minutes apart, then a 30-minute silence ending in a restart. */
function writeLog(path: string, runId: string): void {
  let t = Date.parse(WINDOW.start);
  const log = new RunLog(path, runId, () => new Date(t));
  const base = { jobId: null, durationMs: null };
  const write = (offsetS: number, entry: { agent: string; step: string; outcome: string; detail?: Record<string, unknown> }) => {
    t = Date.parse(WINDOW.start) + offsetS * 1000;
    log.write({ ...base, ...entry });
  };
  write(0, { agent: "runner", step: "run", outcome: "started" });
  write(10, { agent: "scout", step: "scan_issues", outcome: "ok", detail: { found: 20 } });
  write(11, { agent: "scout", step: "scan_issues", outcome: "ok", detail: { found: 27 } });
  for (let i = 1; i <= 5; i++) write(10 + i * 120, { agent: "runner", step: "heartbeat", outcome: "heartbeat" });
  write(10 + 5 * 120 + 30 * 60, { agent: "runner", step: "run", outcome: "resumed" });
}
