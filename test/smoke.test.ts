import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";

test("node:sqlite works under vitest", () => {
  const db = new DatabaseSync(":memory:");
  const row = db.prepare("select 1 as x").get();
  expect(row).toEqual({ x: 1 });
  db.close();
});
