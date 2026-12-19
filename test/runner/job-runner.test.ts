import { describe, expect, it } from "vitest";
import { readRunLog } from "../../src/log/runlog.js";
import { runJob, runQueue } from "../../src/runner/job-runner.js";
import { bootSession, endSession } from "../../src/runner/session.js";
import { enqueue, getJob, listJobs } from "../../src/state/queue.js";
import { addUsage, getRun } from "../../src/state/runs.js";
import { JOB_STEPS } from "../../src/state/types.js";
import { newJob, useTempDb } from "../state/helpers.js";
import { advance, makeHandlers } from "./helpers.js";

const ctx = useTempDb();
const opts = { maxAttemptsPerIssue: 2 };

function setup() {
  const session = bootSession({ dbPath: ctx.path, logDir: `${ctx.dir}/logs` });
  const logFile = `${ctx.dir}/logs/${session.run.id}.jsonl`;
  return { ...session, logFile };
}

const retry = () => Promise.resolve({ kind: "retry" as const, reason: "tests still fail" });

describe("runJob", () => {
  it("runs all five steps in order and finishes done", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const calls: string[] = [];
    const final = await runJob(s.db, s.log, job.id, makeHandlers({}, calls), opts);
    expect(final.status).toBe("done");
    expect(calls).toEqual(JOB_STEPS.map((st) => `a:${st}`));
    expect(final.results).toEqual(Object.fromEntries(JOB_STEPS.map((st) => [st, `${st}-result`])));
    const entries = readRunLog(s.logFile).filter((e) => e.jobId === job.id);
    for (const step of JOB_STEPS) {
      const outcomes = entries.filter((e) => e.step === step).map((e) => e.outcome);
      expect(outcomes).toEqual(["started", "ok"]);
    }
  });

  it("retries once, then accepts, passing lastReason to the second fix", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const seen: Array<string | null> = [];
    let decides = 0;
    const handlers = makeHandlers({
      fix: (c) => {
        seen.push(c.lastReason);
        return advance("fixed");
      },
      decide: () => (++decides === 1 ? retry() : advance("ok")),
    });
    const final = await runJob(s.db, s.log, job.id, handlers, opts);
    expect(final.status).toBe("done");
    expect(final.attempts).toBe(1);
    expect(seen).toEqual([null, "tests still fail"]);
    expect(readRunLog(s.logFile).some((e) => e.outcome === "rejected")).toBe(true);
  });

  it("goes to needs_human after a second rejection and never opens a PR", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const calls: string[] = [];
    const final = await runJob(s.db, s.log, job.id, makeHandlers({ decide: retry }, calls), opts);
    expect(final.status).toBe("needs_human");
    expect(final.lastReason).toBe("rejected twice: tests still fail");
    expect(calls.filter((c) => c.endsWith(":open_pr"))).toEqual([]);
  });

  it("fails a job whose handler throws, and the queue goes on", async () => {
    const s = setup();
    enqueue(s.db, s.run.id, newJob("bad", 2));
    enqueue(s.db, s.run.id, newJob("good", 1));
    const handlers = makeHandlers({
      fix: (c) => (c.job.issueKey === "bad" ? Promise.reject(new Error("boom")) : advance()),
    });
    const res = await runQueue(s.db, s.log, handlers, opts);
    expect(res).toMatchObject({ processed: 2, stopReason: null });
    const byKey = Object.fromEntries(listJobs(s.db).map((j) => [j.issueKey, j]));
    expect(byKey.bad?.status).toBe("failed");
    expect(byKey.bad?.lastReason).toBe("boom");
    expect(byKey.good?.status).toBe("done");
  });

  it("fails a job when a non-decide step asks for retry", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const final = await runJob(s.db, s.log, job.id, makeHandlers({ test: retry }), opts);
    expect(final.status).toBe("failed");
  });

  it("applies finish outcomes", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const finish = () => Promise.resolve({ kind: "finish" as const, status: "skipped" as const, reason: "nope" });
    const final = await runJob(s.db, s.log, job.id, makeHandlers({ fix: finish }), opts);
    expect(final).toMatchObject({ status: "skipped", lastReason: "nope" });
  });

  it("logs a job-level resumed entry when a step was interrupted", async () => {
    const s = setup();
    const job = enqueue(s.db, s.run.id, newJob("a"));
    const { beginStep } = await import("../../src/state/queue.js");
    beginStep(s.db, job.id, "fix");
    await runJob(s.db, s.log, job.id, makeHandlers(), opts);
    const resumed = readRunLog(s.logFile).find((e) => e.jobId === job.id && e.outcome === "resumed");
    expect(resumed?.detail).toMatchObject({ interruptedStep: "fix" });
    expect(getJob(s.db, job.id)?.status).toBe("done");
  });
});

describe("runQueue stopping", () => {
  it("stops on shouldStop before the next job and logs it", async () => {
    const s = setup();
    enqueue(s.db, s.run.id, newJob("a", 2));
    enqueue(s.db, s.run.id, newJob("b", 1));
    let finished = 0;
    const handlers = makeHandlers({ open_pr: () => (finished++, advance()) });
    const res = await runQueue(s.db, s.log, handlers, {
      ...opts,
      shouldStop: () => (finished >= 1 ? "budget exhausted" : null),
    });
    expect(res).toMatchObject({ processed: 1, stopReason: "budget exhausted" });
    expect(getJob(s.db, 2)?.status).toBe("queued");
    const stopped = readRunLog(s.logFile).find((e) => e.outcome === "stopped");
    expect(stopped?.detail).toEqual({ reason: "budget exhausted" });
  });

  it("stops after maxJobs done jobs", async () => {
    const s = setup();
    enqueue(s.db, s.run.id, newJob("a", 2));
    enqueue(s.db, s.run.id, newJob("b", 1));
    const res = await runQueue(s.db, s.log, makeHandlers(), { ...opts, maxJobs: 1 });
    expect(res.processed).toBe(1);
    expect(res.stopReason).toBe("max jobs reached");
  });
});

describe("circuit breaker", () => {
  it("stops after maxConsecutiveFailures failed jobs and leaves the rest queued", async () => {
    const s = setup();
    for (let i = 0; i < 5; i++) enqueue(s.db, s.run.id, newJob(`j${i}`, 10 - i));
    const handlers = makeHandlers({ fix: () => Promise.reject(new Error("systemic")) });
    const res = await runQueue(s.db, s.log, handlers, { ...opts, maxConsecutiveFailures: 3 });
    expect(res.stopReason).toBe("circuit breaker: 3 jobs failed in a row; last error: systemic");
    expect(res.processed).toBe(3);
    expect(listJobs(s.db).filter((j) => j.status === "failed")).toHaveLength(3);
    expect(listJobs(s.db).filter((j) => j.status === "queued")).toHaveLength(2);
    expect(readRunLog(s.logFile).some((e) => e.outcome === "stopped")).toBe(true);
  });

  it("resets the count on a non-failed outcome", async () => {
    const s = setup();
    for (let i = 0; i < 4; i++) enqueue(s.db, s.run.id, newJob(`j${i}`, 10 - i));
    const handlers = makeHandlers({ fix: (c) => (c.job.issueKey === "j2" ? advance() : Promise.reject(new Error("x"))) });
    const res = await runQueue(s.db, s.log, handlers, { ...opts, maxConsecutiveFailures: 3 });
    expect(res).toMatchObject({ processed: 4, stopReason: null });
  });
});

describe("bootSession", () => {
  it("starts fresh, resumes without endSession, and is fresh again after endSession", () => {
    const logDir = `${ctx.dir}/logs`;
    let tick = 0;
    const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
    const boot = () => bootSession({ dbPath: ctx.path, logDir, now });
    const first = boot();
    expect(first.resumed).toBe(false);
    first.db.close();
    const second = boot();
    expect(second.resumed).toBe(true);
    expect(second.run.id).toBe(first.run.id);
    expect(second.run.restarts).toBe(1);
    const entries = readRunLog(`${logDir}/${second.run.id}.jsonl`);
    expect(entries.map((e) => e.outcome)).toEqual(["started", "resumed"]);
    expect(entries[1]?.detail).toEqual({ restarts: 1 });
    endSession(second, "finished", null);
    expect(readRunLog(`${logDir}/${second.run.id}.jsonl`).at(-1)?.outcome).toBe("finished");
    second.db.close();
    const third = boot();
    expect(third.resumed).toBe(false);
    third.db.close();
  });
});

describe("run ownership", () => {
  it("a job queued by run A and worked by run B ends with run_id B and credits B's usage", async () => {
    const a = setup();
    const job = enqueue(a.db, a.run.id, newJob("a"));
    endSession(a, "finished", null);
    const b = setup();
    expect(b.run.id).not.toBe(a.run.id);
    const seen: string[] = [];
    const handlers = makeHandlers({
      fix: (c) => {
        seen.push(c.runId);
        addUsage(b.db, c.runId, 10, 0.5);
        return advance("fixed");
      },
    });
    await runQueue(b.db, b.log, handlers, { ...opts, runId: b.run.id });
    expect(seen).toEqual([b.run.id]);
    expect(getJob(b.db, job.id)?.runId).toBe(b.run.id);
    expect(getRun(b.db, b.run.id)?.tokens).toBe(10);
    expect(getRun(b.db, a.run.id)?.tokens).toBe(0);
  });
});
