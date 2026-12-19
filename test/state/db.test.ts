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
