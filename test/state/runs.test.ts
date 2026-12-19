import { describe, expect, it } from "vitest";
import { openDb, withTransaction } from "../../src/state/db.js";
import {
  addUsage,
  finishRun,
  getRun,
  recordHeartbeat,
  setGate,
  startOrResumeRun,
} from "../../src/state/runs.js";
import { fixedNow, useTempDb } from "./helpers.js";

const ctx = useTempDb();

describe("migrations", () => {
  it("are idempotent across reopen", () => {
    const { run } = startOrResumeRun(ctx.db, fixedNow());
    ctx.db.close();
    const db = openDb(ctx.path);
    const v = db.prepare("SELECT version FROM schema_version").all();
    expect(v).toEqual([{ version: 1 }, { version: 2 }]);
    expect(getRun(db, run.id)?.id).toBe(run.id);
    db.close();
  });

  it("supports :memory:", () => {
    const db = openDb(":memory:");
    expect(db.prepare("SELECT COUNT(*) AS n FROM runs").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("withTransaction", () => {
  it("rolls back on error", () => {
    expect(() =>
      withTransaction(ctx.db, () => {
        ctx.db.prepare("INSERT INTO runs (id, started_at, status) VALUES ('x', 't', 'running')").run();
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(getRun(ctx.db, "x")).toBeNull();
  });
});

describe("runs", () => {
  it("starts, resumes, and starts anew after finish", () => {
    const first = startOrResumeRun(ctx.db, fixedNow());
    expect(first.resumed).toBe(false);
    expect(first.run.id).toBe("run-20261220T235900000Z");
    const second = startOrResumeRun(ctx.db, fixedNow());
    expect(second.resumed).toBe(true);
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.restarts).toBe(1);
    finishRun(ctx.db, first.run.id, "finished", null, fixedNow("2026-12-21T01:00:00.000Z"));
    const finished = getRun(ctx.db, first.run.id);
    expect(finished?.status).toBe("finished");
    expect(finished?.endedAt).toBe("2026-12-21T01:00:00.000Z");
    const third = startOrResumeRun(ctx.db, fixedNow("2026-12-21T02:00:00.000Z"));
    expect(third.resumed).toBe(false);
    expect(third.run.id).not.toBe(first.run.id);
  });

  it("gives a distinct id to a run started again at the same instant", () => {
    const now = fixedNow();
    const first = startOrResumeRun(ctx.db, now);
    finishRun(ctx.db, first.run.id, "finished", null, now);
    const second = startOrResumeRun(ctx.db, now);
    finishRun(ctx.db, second.run.id, "finished", null, now);
    const third = startOrResumeRun(ctx.db, now);
    expect(second.run.id).toBe(`${first.run.id}-2`);
    expect(third.run.id).toBe(`${first.run.id}-3`);
  });

  it("records heartbeat, usage, gates and stop reason", () => {
    const { run } = startOrResumeRun(ctx.db, fixedNow());
    recordHeartbeat(ctx.db, run.id, fixedNow("2026-12-21T00:02:00.000Z"));
    addUsage(ctx.db, run.id, 100, 0.5);
    addUsage(ctx.db, run.id, 50, 0.25);
    setGate(ctx.db, run.id, "before", "ERROR");
    setGate(ctx.db, run.id, "after", "OK");
    finishRun(ctx.db, run.id, "stopped", "budget");
    const r = getRun(ctx.db, run.id);
    expect(r).toMatchObject({
      heartbeatAt: "2026-12-21T00:02:00.000Z",
      tokens: 150,
      costUsd: 0.75,
      gateBefore: "ERROR",
      gateAfter: "OK",
      status: "stopped",
      stopReason: "budget",
    });
  });
});
