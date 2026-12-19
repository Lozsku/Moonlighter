import type { DatabaseSync } from "node:sqlite";
import { RunLog } from "../log/runlog.js";
import { openDb } from "../state/db.js";
import { finishRun, startOrResumeRun } from "../state/runs.js";
import type { Run } from "../state/types.js";

export interface Session {
  db: DatabaseSync;
  run: Run;
  log: RunLog;
  resumed: boolean;
}

export function bootSession(opts: { dbPath: string; logDir: string; now?: () => Date }): Session {
  const db = openDb(opts.dbPath);
  const { run, resumed } = startOrResumeRun(db, opts.now);
  const log = new RunLog(`${opts.logDir}/${run.id}.jsonl`, run.id, opts.now);
  const entry = { agent: "runner", jobId: null, step: "run", durationMs: null };
  if (resumed) log.write({ ...entry, outcome: "resumed", detail: { restarts: run.restarts } });
  else log.write({ ...entry, outcome: "started" });
  return { db, run, log, resumed };
}

export function endSession(session: Session, status: "finished" | "stopped", stopReason: string | null): void {
  finishRun(session.db, session.run.id, status, stopReason);
  session.log.write({
    agent: "runner",
    jobId: null,
    step: "run",
    outcome: status,
    durationMs: null,
    ...(stopReason ? { detail: { stopReason } } : {}),
  });
}
