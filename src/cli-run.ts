import type { DatabaseSync } from "node:sqlite";
import type { CommandSubagentRunner } from "@future-agi/omega-core";
import { fixStep } from "./agents/fixer.js";
import { writeReport } from "./agents/reporter.js";
import type { FixerDeps } from "./agents/fixer.js";
import { openPrStep } from "./agents/pr.js";
import { runScout } from "./agents/scout.js";
import { decideStep, scanStep, testStep } from "./agents/verifier.js";
import type { VerifierDeps } from "./agents/verifier.js";
import type { Config } from "./config.js";
import type { HttpOptions } from "./guardrails/http.js";
import { startHeartbeat } from "./log/runlog.js";
import { runQueue } from "./runner/job-runner.js";
import { bootSession, endSession } from "./runner/session.js";
import type { Session } from "./runner/session.js";
import { withStepRetry } from "./runner/step-retry.js";
import type { StepHandlers } from "./runner/types.js";
import { SonarClient } from "./sonar/client.js";
import { countByStatus, requeueFailed } from "./state/queue.js";
import { getRun, recordHeartbeat } from "./state/runs.js";

export interface RunFlags {
  maxFixes?: number;
  dryRun?: boolean;
  /** Local-time deadline, "HH:MM". */
  until?: string;
}

type Values = { "max-fixes"?: string; "dry-run"?: boolean; "no-dry-run"?: boolean; until?: string };

/** Turns parsed command-line values into run flags, rejecting bad input. */
export function runFlags(values: Values): RunFlags {
  if (values["dry-run"] && values["no-dry-run"]) throw new Error("--dry-run and --no-dry-run cannot be used together");
  const flags: RunFlags = {};
  if (values["max-fixes"] !== undefined) {
    const n = Number(values["max-fixes"]);
    if (!Number.isInteger(n) || n <= 0) throw new Error("--max-fixes must be a positive integer");
    flags.maxFixes = n;
  }
  if (values["dry-run"]) flags.dryRun = true;
  if (values["no-dry-run"]) flags.dryRun = false;
  if (values.until !== undefined) flags.until = values.until;
  return flags;
}

/** Test seams: everything that would reach the network, a child process or the clock. */
export interface RunDeps {
  client?: SonarClient;
  runner?: Pick<CommandSubagentRunner, "run">;
  cloneUrl?: string;
  tirionEnv?: Record<string, string>;
  providers?: FixerDeps["providers"];
  verifier?: Pick<VerifierDeps, "exec" | "sleep" | "pollIntervalMs" | "pollTimeoutMs" | "scannerRoot">;
  http?: HttpOptions;
  now?: () => Date;
  stepRetryDelayMs?: number;
  /** Where the morning report goes; defaults to MORNING_REPORT.md in the current directory. */
  reportPath?: string;
}

type ClientLike = FixerDeps["client"] & VerifierDeps["client"];

const TIRION_ENV = /^(TIRION_|ANTHROPIC_|OPENAI_|OLLAMA_|GOOGLE_|GEMINI_|OPENROUTER_|MISTRAL_|GROQ_)/;

/** What the Tirion child may see: PATH, HOME and provider settings; never SONAR_TOKEN or GITHUB_TOKEN. */
export function tirionEnvFrom(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && (key === "PATH" || key === "HOME" || TIRION_ENV.test(key))) out[key] = value;
  }
  return out;
}

/** The next local occurrence of HH:MM after `now` (today if still ahead, otherwise tomorrow). */
export function parseUntil(text: string, now: Date): Date {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!match) throw new Error(`--until must look like HH:MM (24-hour, local time), got "${text}"`);
  const deadline = new Date(now);
  deadline.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (deadline.getTime() <= now.getTime()) deadline.setDate(deadline.getDate() + 1);
  return deadline;
}

export interface StopOptions {
  db: DatabaseSync;
  runId: string;
  limits: Pick<Config["limits"], "budgetTokens" | "budgetUsd">;
  deadline: Date | null;
  stopRequested: () => boolean;
  now?: () => Date;
}

export function buildShouldStop(opts: StopOptions): () => string | null {
  const now = opts.now ?? (() => new Date());
  return () => {
    if (opts.stopRequested()) return "stop requested";
    const run = getRun(opts.db, opts.runId);
    if (run && run.tokens >= opts.limits.budgetTokens) return "token budget reached";
    if (run && run.costUsd >= opts.limits.budgetUsd) return "cost budget reached";
    if (opts.deadline && now().getTime() >= opts.deadline.getTime()) return "deadline reached";
    return null;
  };
}

/** Flags set by SIGINT/SIGTERM so the current step can finish and save its state. */
export function installStopFlag(proc: Pick<NodeJS.Process, "on" | "off"> = process): { isStopped: () => boolean; dispose: () => void } {
  let stopped = false;
  const handler = (): void => {
    stopped = true;
  };
  proc.on("SIGINT", handler);
  proc.on("SIGTERM", handler);
  return {
    isStopped: () => stopped,
    dispose: () => {
      proc.off("SIGINT", handler);
      proc.off("SIGTERM", handler);
    },
  };
}

export function applyFlags(config: Config, flags: RunFlags): Config {
  return {
    ...config,
    dryRun: flags.dryRun ?? config.dryRun,
    limits: { ...config.limits, maxFixesPerNight: flags.maxFixes ?? config.limits.maxFixesPerNight },
  };
}

export function buildHandlers(config: Config, session: Session, client: ClientLike, deps: RunDeps = {}): StepHandlers {
  const fixer: FixerDeps = {
    db: session.db,
    cfg: config,
    client,
    tirionEnv: deps.tirionEnv ?? tirionEnvFrom(process.env),
    ...(deps.runner ? { runner: deps.runner } : {}),
    ...(deps.cloneUrl ? { cloneUrl: deps.cloneUrl } : {}),
    ...(deps.providers ? { providers: deps.providers } : {}),
  };
  const verifier: VerifierDeps = { cfg: config, client, ...deps.verifier };
  return {
    fix: fixStep(fixer),
    test: testStep(verifier),
    scan: scanStep(verifier),
    decide: decideStep(verifier),
    open_pr: openPrStep({ db: session.db, cfg: config, ...(deps.http ? { http: deps.http } : {}) }),
  };
}

function summarize(db: DatabaseSync, runId: string, stopReason: string | null): string {
  const counts = Object.entries(countByStatus(db)).filter(([, n]) => n > 0);
  const jobs = counts.length ? counts.map(([status, n]) => `${status} ${n}`).join(", ") : "no jobs";
  return `Run ${runId}: ${stopReason ? `stopped (${stopReason})` : "finished"}. Jobs: ${jobs}.`;
}

/** A fresh run gives last night's failed jobs another chance; a resumed run keeps its own state. */
export function requeueOnFreshRun(session: Pick<Session, "db" | "log" | "resumed">): number {
  if (session.resumed) return 0;
  const count = requeueFailed(session.db);
  session.log.write({ agent: "runner", jobId: null, step: "queue", outcome: "requeued", durationMs: null, detail: { count } });
  return count;
}

function clientFor(config: Config, deps: RunDeps): SonarClient {
  return deps.client ?? new SonarClient({ host: config.target.sonarHost, token: config.sonarToken, organization: config.sonarOrganization });
}

/** Writes the morning report. A failure is logged, never thrown, so it cannot break the end of the run. */
export async function reportQuietly(config: Config, session: Session, stopReason: string | null, deps: RunDeps = {}): Promise<void> {
  try {
    await writeReport({
      db: session.db,
      runId: session.run.id,
      logPath: `${config.paths.logDir}/${session.run.id}.jsonl`,
      outPath: deps.reportPath ?? "MORNING_REPORT.md",
      cfg: config,
      client: clientFor(config, deps),
      ending: { stopReason },
      ...(deps.providers ? { providers: deps.providers } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      session.log.write({ agent: "reporter", jobId: null, step: "write_report", outcome: "error", durationMs: null, detail: { message } });
    } catch {
      // Nothing more can be done; the run still ends normally.
    }
  }
}

async function work(config: Config, session: Session, flags: RunFlags, deps: RunDeps, stop: () => boolean): Promise<string | null> {
  const now = deps.now ?? (() => new Date());
  const client = clientFor(config, deps);
  requeueOnFreshRun(session);
  await runScout({ client, db: session.db, runId: session.run.id, log: session.log, config });
  const handlers = withStepRetry(
    buildHandlers(config, session, client, deps),
    deps.stepRetryDelayMs === undefined ? {} : { baseDelayMs: deps.stepRetryDelayMs, maxDelayMs: deps.stepRetryDelayMs },
  );
  const shouldStop = buildShouldStop({
    db: session.db,
    runId: session.run.id,
    limits: config.limits,
    deadline: flags.until ? parseUntil(flags.until, now()) : null,
    stopRequested: stop,
    now,
  });
  const result = await runQueue(session.db, session.log, handlers, {
    maxAttemptsPerIssue: config.limits.maxAttemptsPerIssue,
    maxJobs: config.limits.maxFixesPerNight,
    maxConsecutiveFailures: config.limits.maxConsecutiveFailures,
    shouldStop,
  });
  return result.stopReason;
}

export async function runCommand(baseConfig: Config, flags: RunFlags = {}, deps: RunDeps = {}): Promise<string> {
  const config = applyFlags(baseConfig, flags);
  const session = bootSession({ dbPath: config.paths.stateDb, logDir: config.paths.logDir });
  const stopFlag = installStopFlag();
  const stopHeartbeat = startHeartbeat({
    log: session.log,
    intervalMs: config.heartbeatSeconds * 1000,
    onBeat: () => recordHeartbeat(session.db, session.run.id),
  });
  try {
    const reason = await work(config, session, flags, deps, stopFlag.isStopped);
    await reportQuietly(config, session, reason, deps);
    endSession(session, reason ? "stopped" : "finished", reason);
    return summarize(session.db, session.run.id, reason);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await reportQuietly(config, session, message, deps);
    endSession(session, "stopped", message);
    throw err;
  } finally {
    stopHeartbeat();
    stopFlag.dispose();
  }
}
