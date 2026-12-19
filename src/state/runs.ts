import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "./db.js";
import type { Run, RunStatus } from "./types.js";

type Clock = () => Date;
const defaultNow: Clock = () => new Date();

interface RunRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  status: RunStatus;
  restarts: number;
  stop_reason: string | null;
  gate_before: string | null;
  gate_after: string | null;
  tokens: number;
  cost_usd: number;
  heartbeat_at: string | null;
  pauses: number;
  paused_ms: number;
}

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    restarts: row.restarts,
    stopReason: row.stop_reason,
    gateBefore: row.gate_before,
    gateAfter: row.gate_after,
    tokens: row.tokens,
    costUsd: row.cost_usd,
    heartbeatAt: row.heartbeat_at,
    pauses: row.pauses,
    pausedMs: row.paused_ms,
  };
}

export function getRun(db: DatabaseSync, runId: string): Run | null {
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as unknown as RunRow | undefined;
  return row ? toRun(row) : null;
}

export function latestRun(db: DatabaseSync): Run | null {
  const row = db.prepare("SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT 1").get() as unknown as RunRow | undefined;
  return row ? toRun(row) : null;
}

function requireRun(db: DatabaseSync, runId: string): Run {
  const run = getRun(db, runId);
  if (!run) throw new Error(`Run not found: ${runId}`);
  return run;
}

function newRunId(date: Date): string {
  const stamp = date.toISOString().replace(/[-:.]/g, "");
  return `run-${stamp}`;
}

function freeRunId(db: DatabaseSync, base: string): string {
  const exists = db.prepare("SELECT 1 AS found FROM runs WHERE id = ?");
  let id = base;
  for (let n = 2; exists.get(id); n++) id = `${base}-${n}`;
  return id;
}

function insertRun(db: DatabaseSync, now: Clock): Run {
  const date = now();
  const id = freeRunId(db, newRunId(date));
  db.prepare("INSERT INTO runs (id, started_at, status) VALUES (?, ?, 'running')").run(id, date.toISOString());
  return requireRun(db, id);
}

export function startOrResumeRun(db: DatabaseSync, now: Clock = defaultNow): { run: Run; resumed: boolean } {
  return withTransaction(db, () => {
    const existing = db.prepare("SELECT id FROM runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1").get() as
      | { id: string }
      | undefined;
    if (!existing) return { run: insertRun(db, now), resumed: false };
    db.prepare("UPDATE runs SET restarts = restarts + 1 WHERE id = ?").run(existing.id);
    return { run: requireRun(db, existing.id), resumed: true };
  });
}

export function finishRun(
  db: DatabaseSync,
  runId: string,
  status: "finished" | "stopped",
  stopReason: string | null,
  now: Clock = defaultNow,
): void {
  db.prepare("UPDATE runs SET status = ?, stop_reason = ?, ended_at = ? WHERE id = ?").run(
    status,
    stopReason,
    now().toISOString(),
    runId,
  );
}

export function recordHeartbeat(db: DatabaseSync, runId: string, now: Clock = defaultNow): void {
  db.prepare("UPDATE runs SET heartbeat_at = ? WHERE id = ?").run(now().toISOString(), runId);
}

export function addUsage(db: DatabaseSync, runId: string, tokens: number, costUsd: number): void {
  db.prepare("UPDATE runs SET tokens = tokens + ?, cost_usd = cost_usd + ? WHERE id = ?").run(tokens, costUsd, runId);
}

/** Counts one cool-down and the time it took. */
export function recordPause(db: DatabaseSync, runId: string, pausedMs: number): void {
  db.prepare("UPDATE runs SET pauses = pauses + 1, paused_ms = paused_ms + ? WHERE id = ?").run(Math.max(0, Math.round(pausedMs)), runId);
}

export function setGate(db: DatabaseSync, runId: string, which: "before" | "after", status: string): void {
  const sql =
    which === "before" ? "UPDATE runs SET gate_before = ? WHERE id = ?" : "UPDATE runs SET gate_after = ? WHERE id = ?";
  db.prepare(sql).run(status, runId);
}
