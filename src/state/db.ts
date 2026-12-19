import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS: readonly string[] = [
  `CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    status TEXT NOT NULL,
    restarts INTEGER NOT NULL DEFAULT 0,
    stop_reason TEXT,
    gate_before TEXT,
    gate_after TEXT,
    tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    heartbeat_at TEXT
  );
  CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id),
    issue_key TEXT NOT NULL UNIQUE,
    rule TEXT NOT NULL,
    file TEXT NOT NULL,
    line INTEGER,
    severity TEXT NOT NULL,
    effort INTEGER,
    rank REAL NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL,
    step TEXT,
    step_started_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    results TEXT NOT NULL DEFAULT '{}',
    branch TEXT,
    pr_url TEXT,
    explanation TEXT,
    last_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_jobs_status_rank ON jobs(status, rank);`,
  `ALTER TABLE runs ADD COLUMN pauses INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE runs ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0;`,
];

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function currentVersion(db: DatabaseSync): number {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number | null };
  return row.v ?? 0;
}

function applyMigration(db: DatabaseSync, version: number, sql: string): void {
  withTransaction(db, () => {
    db.exec(sql);
    db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(version);
  });
}

function migrate(db: DatabaseSync): void {
  const stored = currentVersion(db);
  MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    if (version > stored) applyMigration(db, version, sql);
  });
}

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);
  return db;
}
