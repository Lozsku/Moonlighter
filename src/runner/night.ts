import type { DatabaseSync } from "node:sqlite";
import type { RunLog } from "../log/runlog.js";
import { coolDown } from "./cooldown.js";
import type { Sleep } from "./cooldown.js";
import { runQueue } from "./job-runner.js";
import type { StepHandlers } from "./types.js";

const MINUTE_MS = 60_000;

export interface NightLimits {
  maxAttemptsPerIssue: number;
  maxFixesPerNight: number;
  maxConsecutiveFailures: number;
  maxCooldowns: number;
  cooldownMinutes: number;
  idlePollMinutes: number;
  /** Only used with a deadline. 0 or missing = no pacing. */
  minMinutesBetweenFixes?: number;
}

export interface NightEnv {
  db: DatabaseSync;
  log: RunLog;
  runId: string;
  handlers: StepHandlers;
  limits: NightLimits;
  /** Null without --until: the run ends when the queue is empty. */
  deadline: Date | null;
  shouldStop: () => string | null;
  /** Looks for new work (the Scout). */
  scout: () => Promise<unknown>;
  now: () => Date;
  sleep: Sleep;
  signal?: AbortSignal;
}

interface Drain {
  stopReason: string | null;
  done: number;
}

/** Works the queue; after a plan limit or a circuit breaker it waits and continues, at most maxCooldowns times. */
const LIMIT_REACHED = "max jobs reached";

/** With a deadline and a pace, waits until minMinutesBetweenFixes have passed since the previous job started. */
function makePacer(env: NightEnv): (() => Promise<void>) | undefined {
  const paceMs = (env.limits.minMinutesBetweenFixes ?? 0) * MINUTE_MS;
  const deadline = env.deadline;
  if (paceMs <= 0 || deadline === null) return undefined;
  let lastStart: number | null = null;
  return async () => {
    const now = env.now().getTime();
    if (lastStart !== null && lastStart + paceMs > now) {
      const wake = Math.min(lastStart + paceMs, deadline.getTime());
      if (wake > now) {
        env.log.write({ agent: "runner", jobId: null, step: "queue", outcome: "paced", durationMs: null, detail: { nextJobAt: new Date(wake).toISOString() } });
        await env.sleep(wake - now, env.signal);
      }
    }
    lastStart = env.now().getTime();
  };
}

async function drain(env: NightEnv, doneBefore: number, beforeJob?: () => Promise<void>): Promise<Drain> {
  const { limits } = env;
  let done = doneBefore;
  for (let cooldowns = 0; ; cooldowns++) {
    const remaining = limits.maxFixesPerNight - done;
    if (remaining <= 0) return { stopReason: LIMIT_REACHED, done };
    const result = await runQueue(env.db, env.log, env.handlers, {
      runId: env.runId,
      maxAttemptsPerIssue: limits.maxAttemptsPerIssue,
      maxJobs: remaining,
      maxConsecutiveFailures: limits.maxConsecutiveFailures,
      shouldStop: env.shouldStop,
      ...(beforeJob ? { beforeJob } : {}),
    });
    done += result.done;
    if (!result.pause) return { stopReason: result.stopReason, done };
    const stop = env.shouldStop();
    if (stop) return { stopReason: stop, done };
    if (cooldowns >= limits.maxCooldowns) return { stopReason: `${result.stopReason} (gave up after ${limits.maxCooldowns} cool-downs)`, done };
    await coolDown({ ...env, cooldownMinutes: limits.cooldownMinutes }, result.pause);
  }
}

/** Sleeps until the next Scout; returns a stop reason if the run should end instead. */
async function idle(env: NightEnv): Promise<string | null> {
  const before = env.shouldStop();
  if (before) return before;
  const now = env.now();
  const wake = Math.min(now.getTime() + env.limits.idlePollMinutes * MINUTE_MS, env.deadline?.getTime() ?? Infinity);
  env.log.write({ agent: "runner", jobId: null, step: "queue", outcome: "idle", durationMs: null, detail: { nextScoutAt: new Date(wake).toISOString() } });
  await env.sleep(wake - now.getTime(), env.signal);
  return env.shouldStop();
}

/** A failed re-scan (for example a network blip) must not end a night; the log already holds the error. */
async function scoutAgain(env: NightEnv): Promise<void> {
  try {
    await env.scout();
  } catch {
    // Logged by the Scout; try again at the next poll.
  }
}

/** The fix limit is hit but a deadline is set: start no more fixes, keep idling until the deadline. */
async function idleUntilDeadline(env: NightEnv, deadline: Date): Promise<string> {
  env.log.write({ agent: "runner", jobId: null, step: "queue", outcome: "limit_reached", durationMs: null, detail: { maxFixes: env.limits.maxFixesPerNight } });
  for (;;) {
    const stop = env.shouldStop();
    if (stop) return stop === "deadline reached" ? "deadline reached (fix limit hit earlier)" : stop;
    await env.sleep(Math.max(0, deadline.getTime() - env.now().getTime()), env.signal);
  }
}

/** The whole unattended run after the first scout: work, cool down, and (with a deadline) wait for new work. */
export async function runNight(env: NightEnv): Promise<string | null> {
  let done = 0;
  const beforeJob = makePacer(env);
  for (;;) {
    const result = await drain(env, done, beforeJob);
    done = result.done;
    if (result.stopReason === LIMIT_REACHED && env.deadline !== null) return idleUntilDeadline(env, env.deadline);
    if (result.stopReason !== null || env.deadline === null) return result.stopReason;
    const stop = await idle(env);
    if (stop) return stop;
    await scoutAgain(env);
  }
}
