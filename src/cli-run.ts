import type { DatabaseSync } from "node:sqlite";
import type { CommandSubagentRunner } from "@future-agi/omega-core";
import { fixStep } from "./agents/fixer.js";
import { DEFAULT_STEP_MS, simulateHandlers, simulateScout } from "./agents/simulate.js";
import { writeReport } from "./agents/reporter.js";
import type { FixerDeps } from "./agents/fixer.js";
import { openPrStep } from "./agents/pr.js";
import { runScout } from "./agents/scout.js";
import { decideStep, scanStep, testStep } from "./agents/verifier.js";
import type { VerifierDeps } from "./agents/verifier.js";
import { simulationConfig } from "./config.js";
import type { Config } from "./config.js";
import type { HttpOptions } from "./guardrails/http.js";
import { startHeartbeat } from "./log/runlog.js";
import { abortableSleep } from "./runner/cooldown.js";
import type { Sleep } from "./runner/cooldown.js";
import { runNight } from "./runner/night.js";
import type { NightEnv } from "./runner/night.js";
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
  /** Fake step handlers: no Sonar, no model, no Tirion. */
  simulate?: boolean;
  stepMs?: number;
}

type Values = {
  "max-fixes"?: string;
  "dry-run"?: boolean;
  "no-dry-run"?: boolean;
  until?: string;
  simulate?: boolean;
  "step-ms"?: string;
};

function positiveInt(text: string, flag: string): number {
  const n = Number(text);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${flag} must be a positive integer`);
  return n;
}

/** Turns parsed command-line values into run flags, rejecting bad input. */
export function runFlags(values: Values): RunFlags {
  if (values["dry-run"] && values["no-dry-run"]) throw new Error("--dry-run and --no-dry-run cannot be used together");
  const flags: RunFlags = {};
  if (values["max-fixes"] !== undefined) flags.maxFixes = positiveInt(values["max-fixes"], "--max-fixes");
  if (values["step-ms"] !== undefined) flags.stepMs = positiveInt(values["step-ms"], "--step-ms");
  if (values.simulate) flags.simulate = true;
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
  /** Waits for cool-downs, idle polls and simulated steps; aborts when the signal fires. */
  sleep?: Sleep;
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
export function installStopFlag(proc: Pick<NodeJS.Process, "on" | "off"> = process): { isStopped: () => boolean; signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  let stopped = false;
  const handler = (): void => {
    stopped = true;
    controller.abort();
  };
  proc.on("SIGINT", handler);
  proc.on("SIGTERM", handler);
  return {
    isStopped: () => stopped,
    signal: controller.signal,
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
export async function reportQuietly(config: Config, session: Session, stopReason: string | null, deps: RunDeps = {}, simulated = false): Promise<void> {
  try {
    await writeReport({
      db: session.db,
      runId: session.run.id,
      logPath: `${config.paths.logDir}/${session.run.id}.jsonl`,
      outPath: deps.reportPath ?? "MORNING_REPORT.md",
      cfg: config,
      ...(simulated ? { skipSummary: true } : { client: clientFor(config, deps) }),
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

interface RunPlan {
  handlers: StepHandlers;
  scout: () => Promise<unknown>;
  report: (session: Session, stopReason: string | null) => Promise<void>;
}

interface Control {
  stop: () => boolean;
  signal: AbortSignal;
}

function nightEnv(config: Config, session: Session, flags: RunFlags, deps: RunDeps, plan: RunPlan, control: Control): NightEnv {
  const now = deps.now ?? (() => new Date());
  const deadline = flags.until ? parseUntil(flags.until, now()) : null;
  return {
    db: session.db,
    log: session.log,
    runId: session.run.id,
    handlers: plan.handlers,
    limits: { ...config.limits },
    deadline,
    shouldStop: buildShouldStop({ db: session.db, runId: session.run.id, limits: config.limits, deadline, stopRequested: control.stop, now }),
    scout: plan.scout,
    now,
    sleep: deps.sleep ?? abortableSleep,
    signal: control.signal,
  };
}

async function work(config: Config, session: Session, flags: RunFlags, deps: RunDeps, plan: RunPlan, control: Control): Promise<string | null> {
  requeueOnFreshRun(session);
  await plan.scout();
  return runNight(nightEnv(config, session, flags, deps, plan, control));
}

function realPlan(config: Config, session: Session, deps: RunDeps): RunPlan {
  const client = clientFor(config, deps);
  const retry = deps.stepRetryDelayMs === undefined ? {} : { baseDelayMs: deps.stepRetryDelayMs, maxDelayMs: deps.stepRetryDelayMs };
  return {
    handlers: withStepRetry(buildHandlers(config, session, client, deps), retry),
    scout: () => runScout({ client, db: session.db, runId: session.run.id, log: session.log, config }),
    report: (s, reason) => reportQuietly(config, s, reason, deps),
  };
}

/** The run's lifecycle: boot or resume the session, heartbeat, work, report, end. Shared by real and simulated runs. */
async function execute(
  config: Config,
  flags: RunFlags,
  deps: RunDeps,
  makePlan: (session: Session) => RunPlan,
  startDetail?: Record<string, unknown>,
): Promise<string> {
  const session = bootSession({ dbPath: config.paths.stateDb, logDir: config.paths.logDir, ...(startDetail ? { startDetail } : {}) });
  const stopFlag = installStopFlag();
  const stopHeartbeat = startHeartbeat({
    log: session.log,
    intervalMs: config.heartbeatSeconds * 1000,
    onBeat: () => recordHeartbeat(session.db, session.run.id),
  });
  const plan = makePlan(session);
  try {
    const reason = await work(config, session, flags, deps, plan, { stop: stopFlag.isStopped, signal: stopFlag.signal });
    await plan.report(session, reason);
    endSession(session, reason ? "stopped" : "finished", reason);
    return summarize(session.db, session.run.id, reason);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await plan.report(session, message);
    endSession(session, "stopped", message);
    throw err;
  } finally {
    stopHeartbeat();
    stopFlag.dispose();
  }
}

export function runCommand(baseConfig: Config, flags: RunFlags = {}, deps: RunDeps = {}): Promise<string> {
  const config = applyFlags(baseConfig, flags);
  return execute(config, flags, deps, (session) => realPlan(config, session, deps));
}

/** `run --simulate`: the real state, queue, runner, log, heartbeat and reporter with fake steps. */
export function simulateCommand(flags: RunFlags = {}, deps: RunDeps = {}): Promise<string> {
  const config = applyFlags(simulationConfig(), flags);
  const stepMs = flags.stepMs ?? DEFAULT_STEP_MS;
  const reportPath = deps.reportPath ?? `${config.paths.logDir}/MORNING_REPORT.md`;
  return execute(
    config,
    flags,
    deps,
    (session) => ({
      handlers: simulateHandlers({ stepMs, ...(deps.sleep ? { sleep: deps.sleep } : {}) }),
      scout: () => simulateScout({ db: session.db, runId: session.run.id, log: session.log }),
      report: (s, reason) => reportQuietly(config, s, reason, { ...deps, reportPath }, true),
    }),
    { simulated: true },
  );
}
