import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openDb } from "../../src/state/db.js";

it("creates missing parent directories for the database path", () => {
  const root = mkdtempSync(join(tmpdir(), "moonlighter-db-"));
  try {
    const path = join(root, "a", "b", "moonlighter.db");
    const db = openDb(path);
    db.close();
    expect(existsSync(path)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("migration 2 adds the pause columns once and survives a reopen", () => {
  const root = mkdtempSync(join(tmpdir(), "moonlighter-db-"));
  try {
    const path = join(root, "m.db");
    openDb(path).close();
    const db = openDb(path);
    const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all();
    expect(versions).toEqual([{ version: 1 }, { version: 2 }]);
    const columns = (db.prepare("PRAGMA table_info(runs)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["pauses", "paused_ms"]));
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
