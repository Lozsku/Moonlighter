import type { DatabaseSync } from "node:sqlite";
import type { RunLog } from "../log/runlog.js";
import { requeueFailed } from "../state/queue.js";
import { recordPause } from "../state/runs.js";
import type { PauseRequest } from "./types.js";

const MINUTE_MS = 60_000;
/** After a stated reset time, wait a little longer so the limit has really lifted. */
const RESUME_MARGIN_MS = 2 * MINUTE_MS;

/** Tirion hit a usage limit of the plan. The job stays at its step and is retried after a pause. */
export class PlanLimitError extends Error {
  readonly resumeAt: Date | undefined;

  constructor(message: string, resumeAt?: Date) {
    super(message);
    this.name = "PlanLimitError";
    this.resumeAt = resumeAt;
  }
}

export const isPauseError = (err: unknown): err is PlanLimitError => err instanceof PlanLimitError;

/** True when the text contains any pattern (case-insensitive substring). */
export function matchesLimit(text: string, patterns: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return patterns.some((p) => p !== "" && lower.includes(p.toLowerCase()));
}

const RESET_AT = /resets?\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?m\b)?/i;

function hourOf(hour: number, meridiem: string | undefined): number | null {
  if (meridiem === undefined) return hour <= 23 ? hour : null;
  if (hour < 1 || hour > 12) return null;
  const base = hour % 12;
  return meridiem.toLowerCase() === "p" ? base + 12 : base;
}

/** Parses "resets at 3:40 PM" or "resets at 15:40" (local time) into the next such moment after `now`. */
export function parseResetTime(text: string, now: Date): Date | undefined {
  const match = RESET_AT.exec(text);
  if (!match) return undefined;
  const hasClockShape = match[2] !== undefined || match[3] !== undefined;
  const hour = hourOf(Number(match[1]), match[3]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  if (!hasClockShape || hour === null || minute > 59) return undefined;
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** Resolves after ms, or at once when the signal aborts. The timer keeps the process alive. */
export const abortableSleep: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener("abort", done, { once: true });
  });

/** How long to wait: until the reset time (plus a margin) or the default, but never past the deadline. */
export function pauseDurationMs(pause: PauseRequest, now: Date, cooldownMinutes: number, deadline: Date | null): number {
  const wanted = pause.resumeAt ? pause.resumeAt.getTime() + RESUME_MARGIN_MS - now.getTime() : cooldownMinutes * MINUTE_MS;
  const room = deadline ? deadline.getTime() - now.getTime() : Infinity;
  return Math.max(0, Math.min(wanted, room));
}

export interface CooldownEnv {
  db: DatabaseSync;
  log: RunLog;
  runId: string;
  now: () => Date;
  sleep: Sleep;
  signal?: AbortSignal;
  deadline: Date | null;
  cooldownMinutes: number;
}

function logPause(env: CooldownEnv, outcome: string, detail: Record<string, unknown>): void {
  env.log.write({ agent: "runner", jobId: null, step: "queue", outcome, durationMs: null, detail });
}

/** Waits out a pause, then gives failed jobs another chance. The heartbeat keeps running meanwhile. */
export async function coolDown(env: CooldownEnv, pause: PauseRequest): Promise<void> {
  const began = env.now();
  const ms = pauseDurationMs(pause, began, env.cooldownMinutes, env.deadline);
  logPause(env, "paused", { reason: pause.reason, until: new Date(began.getTime() + ms).toISOString() });
  await env.sleep(ms, env.signal);
  const pausedMs = env.now().getTime() - began.getTime();
  recordPause(env.db, env.runId, pausedMs);
  const requeued = requeueFailed(env.db);
  logPause(env, "resumed_after_pause", { pausedMs, requeued });
}
