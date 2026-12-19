import { describe, expect, it } from "vitest";
import { openDb } from "../../src/state/db.js";
import {
  beginStep,
  completeStep,
  countByStatus,
  enqueue,
  finishJob,
  getJob,
  listJobs,
  nextJob,
  requeueFailed,
  sendBackToFix,
  setJobFields,
  skip,
} from "../../src/state/queue.js";
import { startOrResumeRun } from "../../src/state/runs.js";
import { JOB_STEPS } from "../../src/state/types.js";
import { fixedNow, newJob, useTempDb } from "./helpers.js";

const ctx = useTempDb();
const runId = () => startOrResumeRun(ctx.db, fixedNow()).run.id;

function walk(id: number, steps = JOB_STEPS) {
  for (const s of steps) {
    beginStep(ctx.db, id, s);
    completeStep(ctx.db, id, s, { ok: s });
  }
}

describe("enqueue", () => {
  it("is idempotent and does not reset progress", () => {
    const r = runId();
    const a = enqueue(ctx.db, r, newJob("k1", 1));
    expect(a).toMatchObject({ status: "queued", step: "fix" });
    walk(a.id, ["fix", "test", "scan"]);
    beginStep(ctx.db, a.id, "decide");
    sendBackToFix(ctx.db, a.id, "again");
    const again = enqueue(ctx.db, r, newJob("k1", 9, { message: "new" }));
    expect(listJobs(ctx.db)).toHaveLength(1);
    expect(again).toMatchObject({ step: "fix", attempts: 1, message: "msg k1", rank: 1 });
    expect(again.results).toHaveProperty("fix");
  });

  it("updates rank and message while still queued", () => {
    const r = runId();
    enqueue(ctx.db, r, newJob("k1", 1));
    const again = enqueue(ctx.db, r, newJob("k1", 9, { message: "new" }));
    expect(again).toMatchObject({ rank: 9, message: "new", status: "queued" });
  });
});

describe("skip", () => {
  it("skips queued/new jobs but never overwrites progressed ones", () => {
    const r = runId();
    const s = skip(ctx.db, r, newJob("s1"), "too big");
    expect(s).toMatchObject({ status: "skipped", lastReason: "too big", step: null });
    const q = enqueue(ctx.db, r, newJob("q1"));
    expect(skip(ctx.db, r, newJob("q1"), "r").status).toBe("skipped");
    const p = enqueue(ctx.db, r, newJob("p1"));
    beginStep(ctx.db, p.id, "fix");
    expect(skip(ctx.db, r, newJob("p1"), "r").status).toBe("in_progress");
    expect(q.id).not.toBe(p.id);
  });
});

describe("nextJob", () => {
  it("prefers in_progress, then rank, then id", () => {
    const r = runId();
    expect(nextJob(ctx.db)).toBeNull();
    const low = enqueue(ctx.db, r, newJob("low", 1));
    const hiA = enqueue(ctx.db, r, newJob("hiA", 5));
    const hiB = enqueue(ctx.db, r, newJob("hiB", 5));
    expect(nextJob(ctx.db)?.id).toBe(hiA.id);
    beginStep(ctx.db, low.id, "fix");
    expect(nextJob(ctx.db)?.id).toBe(low.id);
    completeStep(ctx.db, low.id, "fix", null);
    finishJob(ctx.db, low.id, "failed", "x");
    expect(nextJob(ctx.db)?.id).toBe(hiA.id);
    finishJob(ctx.db, hiA.id, "skipped", "x");
    expect(nextJob(ctx.db)?.id).toBe(hiB.id);
  });
});

describe("step walk and guards", () => {
  it("walks all steps to done", () => {
    const j = enqueue(ctx.db, runId(), newJob("w"));
    walk(j.id);
    const done = getJob(ctx.db, j.id)!;
    expect(done).toMatchObject({ status: "done", step: null, stepStartedAt: null });
    expect(Object.keys(done.results)).toEqual([...JOB_STEPS]);
    expect(() => beginStep(ctx.db, j.id, "fix")).toThrow(/status done/);
  });

  it("rejects wrong steps, unbegun completion, unknown jobs", () => {
    const j = enqueue(ctx.db, runId(), newJob("g"));
    expect(() => completeStep(ctx.db, j.id, "test", 1)).toThrow(/not test/);
    expect(() => completeStep(ctx.db, j.id, "fix", 1)).toThrow(/not begun/);
    expect(() => beginStep(ctx.db, j.id, "test")).toThrow(/not test/);
    expect(() => sendBackToFix(ctx.db, j.id, "r")).toThrow(/not decide/);
    expect(() => beginStep(ctx.db, 999, "fix")).toThrow(/not found/);
    expect(() => finishJob(ctx.db, 999, "failed", "r")).toThrow(/not found/);
  });

  it("sends back to fix from decide", () => {
    const j = enqueue(ctx.db, runId(), newJob("b"));
    walk(j.id, ["fix", "test", "scan"]);
    sendBackToFix(ctx.db, j.id, "still failing");
    const back = getJob(ctx.db, j.id)!;
    expect(back).toMatchObject({ attempts: 1, step: "fix", lastReason: "still failing", status: "in_progress" });
    expect(Object.keys(back.results)).toEqual(["fix", "test", "scan"]);
  });
});

describe("sendBackToFix from decide", () => {
  it("works once decide is reached", () => {
    const j = enqueue(ctx.db, runId(), newJob("d"));
    walk(j.id, ["fix", "test", "scan"]);
    beginStep(ctx.db, j.id, "decide");
    expect(sendBackToFix(ctx.db, j.id, "r").step).toBe("fix");
  });
});

describe("crash recovery", () => {
  it("resumes the interrupted step after reopen", () => {
    const j = enqueue(ctx.db, runId(), newJob("c"));
    walk(j.id, ["fix"]);
    beginStep(ctx.db, j.id, "test", fixedNow("2026-12-21T00:00:00.000Z"));
    ctx.db.close();
    const db = openDb(ctx.path);
    const n = nextJob(db)!;
    expect(n).toMatchObject({ id: j.id, step: "test", stepStartedAt: "2026-12-21T00:00:00.000Z" });
    expect(n.results).toEqual({ fix: { ok: "fix" } });
    db.close();
  });
});

describe("fields and counts", () => {
  it("sets fields and counts statuses", () => {
    const j = enqueue(ctx.db, runId(), newJob("f"));
    expect(Object.values(countByStatus(ctx.db)).every((n) => n === 0)).toBe(false);
    setJobFields(ctx.db, j.id, { branch: "moonlighter/x", prUrl: "http://pr" });
    setJobFields(ctx.db, j.id, { explanation: "why" });
    expect(getJob(ctx.db, j.id)).toMatchObject({ branch: "moonlighter/x", prUrl: "http://pr", explanation: "why" });
    finishJob(ctx.db, j.id, "needs_human", "unsure");
    expect(listJobs(ctx.db, { status: "needs_human" })).toHaveLength(1);
    expect(listJobs(ctx.db, { status: "queued" })).toHaveLength(0);
    expect(countByStatus(ctx.db)).toMatchObject({ needs_human: 1, queued: 0, done: 0 });
  });

  it("returns zeros when empty", () => {
    expect(countByStatus(ctx.db)).toEqual({
      queued: 0,
      in_progress: 0,
      done: 0,
      needs_human: 0,
      skipped: 0,
      failed: 0,
    });
    expect(getJob(ctx.db, 1)).toBeNull();
  });
});

describe("requeueFailed", () => {
  it("puts failed jobs back at fix, keeping attempts, results and last_reason", () => {
    const r = runId();
    const a = enqueue(ctx.db, r, newJob("f1", 2));
    const b = enqueue(ctx.db, r, newJob("f2", 1));
    beginStep(ctx.db, a.id, "fix");
    completeStep(ctx.db, a.id, "fix", { ok: 1 });
    finishJob(ctx.db, a.id, "failed", "boom");
    finishJob(ctx.db, b.id, "needs_human", "meh");
    expect(requeueFailed(ctx.db)).toBe(1);
    expect(getJob(ctx.db, a.id)).toMatchObject({ status: "queued", step: "fix", stepStartedAt: null, lastReason: "boom", results: { fix: { ok: 1 } } });
    expect(getJob(ctx.db, b.id)?.status).toBe("needs_human");
    expect(requeueFailed(ctx.db)).toBe(0);
  });
});
