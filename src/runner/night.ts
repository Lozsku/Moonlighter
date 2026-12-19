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
async function drain(env: NightEnv, doneBefore: number): Promise<Drain> {
  const { limits } = env;
  let done = doneBefore;
  for (let cooldowns = 0; ; cooldowns++) {
    const remaining = limits.maxFixesPerNight - done;
    if (remaining <= 0) return { stopReason: "max jobs reached", done };
    const result = await runQueue(env.db, env.log, env.handlers, {
      runId: env.runId,
      maxAttemptsPerIssue: limits.maxAttemptsPerIssue,
      maxJobs: remaining,
      maxConsecutiveFailures: limits.maxConsecutiveFailures,
      shouldStop: env.shouldStop,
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

/** The whole unattended run after the first scout: work, cool down, and (with a deadline) wait for new work. */
export async function runNight(env: NightEnv): Promise<string | null> {
  let done = 0;
  for (;;) {
    const result = await drain(env, done);
    done = result.done;
    if (result.stopReason !== null || env.deadline === null) return result.stopReason;
    const stop = await idle(env);
    if (stop) return stop;
    await scoutAgain(env);
  }
}
