import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach } from "vitest";
import { openDb } from "../../src/state/db.js";
import type { NewJob } from "../../src/state/types.js";

export interface Ctx {
  dir: string;
  path: string;
  db: DatabaseSync;
}

export function useTempDb(): Ctx {
  const ctx = {} as Ctx;
  beforeEach(() => {
    ctx.dir = mkdtempSync(join(tmpdir(), "moonlighter-state-"));
    ctx.path = join(ctx.dir, "state.db");
    ctx.db = openDb(ctx.path);
  });
  afterEach(() => {
    try {
      ctx.db.close();
    } catch {
      // already closed by the test
    }
    rmSync(ctx.dir, { recursive: true, force: true });
  });
  return ctx;
}

export function newJob(key: string, rank = 1, over: Partial<NewJob> = {}): NewJob {
  return {
    issueKey: key,
    rule: "ts:S1",
    file: "a.ts",
    line: 3,
    severity: "MAJOR",
    effort: 5,
    rank,
    message: `msg ${key}`,
    ...over,
  };
}

export const fixedNow = (iso = "2026-12-20T23:59:00.000Z") => () => new Date(iso);
