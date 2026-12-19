import { describe, expect, it, vi } from "vitest";
import { collectReport, renderReport } from "../../src/agents/reporter.js";
import { buildShouldStop } from "../../src/cli-run.js";
import { readRunLog } from "../../src/log/runlog.js";
import { PlanLimitError } from "../../src/runner/cooldown.js";
import { runNight } from "../../src/runner/night.js";
import type { NightEnv } from "../../src/runner/night.js";
import { bootSession } from "../../src/runner/session.js";
import { enqueue, getJob, listJobs } from "../../src/state/queue.js";
import { getRun } from "../../src/state/runs.js";
import { newJob, useTempDb } from "../state/helpers.js";
import { makeHandlers } from "./helpers.js";

const ctx = useTempDb();
const START = new Date("2026-12-20T22:00:00");
const MIN = 60_000;

const limits = { maxAttemptsPerIssue: 2, maxFixesPerNight: 10, maxConsecutiveFailures: 3, maxCooldowns: 6, cooldownMinutes: 30, idlePollMinutes: 20 };

/** A virtual clock: sleeping moves time forward (unless aborted) and records the request. */
function setup(over: Partial<NightEnv> = {}, stopRequested: () => boolean = () => false) {
  const session = bootSession({ dbPath: ctx.path, logDir: `${ctx.dir}/logs` });
  let time = START.getTime();
  const sleeps: number[] = [];
  const now = () => new Date(time);
  const sleep = vi.fn(async (ms: number, signal?: AbortSignal) => {
    sleeps.push(ms);
    if (!signal?.aborted) time += ms;
  });
  const deadline = over.deadline ?? null;
  const base: NightEnv = {
    db: session.db,
    log: session.log,
    runId: session.run.id,
    handlers: makeHandlers(),
    limits,
    deadline,
    shouldStop: buildShouldStop({ db: session.db, runId: session.run.id, limits: { budgetTokens: 1e9, budgetUsd: 1e9 }, deadline, stopRequested, now }),
    scout: async () => undefined,
    now,
    sleep,
    ...over,
  };
  const log = () => readRunLog(`${ctx.dir}/logs/${session.run.id}.jsonl`);
  return { session, env: base, sleeps, sleep, log, now };
}

const outcomes = (entries: ReturnType<ReturnType<typeof setup>["log"]>, outcome: string) => entries.filter((e) => e.outcome === outcome);

describe("plan limit", () => {
  it("pauses until the reset time, resumes, finishes the job and never marks it failed", async () => {
    const t = setup();
    const job = enqueue(t.session.db, t.session.run.id, newJob("a"));
    const resumeAt = new Date(START.getTime() + 10 * MIN);
    let thrown = false;
    const handlers = makeHandlers({
      test: async (c) => {
        if (!thrown) {
          thrown = true;
          throw new PlanLimitError("usage limit", resumeAt);
        }
        return { kind: "advance", result: c.job.step };
      },
    });
    const reason = await runNight({ ...t.env, handlers });
    expect(reason).toBeNull();
    expect(getJob(t.session.db, job.id)).toMatchObject({ status: "done", lastReason: null });
    expect(t.sleeps).toEqual([12 * MIN]);
    const log = t.log();
    expect(outcomes(log, "paused")[0]?.detail).toMatchObject({ until: new Date(resumeAt.getTime() + 2 * MIN).toISOString() });
    expect(outcomes(log, "resumed_after_pause")).toHaveLength(1);
    expect(log.some((e) => e.outcome === "error" && e.step === "test")).toBe(true);
    expect(getRun(t.session.db, t.session.run.id)).toMatchObject({ pauses: 1, pausedMs: 12 * MIN });
    const logPath = `${ctx.dir}/logs/${t.session.run.id}.jsonl`;
    expect(renderReport(collectReport(t.session.db, t.session.run.id, logPath))).toContain("Paused 1 time (12 min) for plan limits or failures.");
  });
});

describe("circuit breaker", () => {
  it("cools down, requeues the failed jobs and succeeds afterwards", async () => {
    const t = setup({ limits: { ...limits, maxConsecutiveFailures: 2 } });
    for (const key of ["a", "b"]) enqueue(t.session.db, t.session.run.id, newJob(key));
    let healthy = false;
    t.sleep.mockImplementation(async (ms: number) => {
      t.sleeps.push(ms);
      healthy = true;
    });
    const handlers = makeHandlers({
      fix: async () => {
        if (!healthy) throw new Error("systemic outage");
        return { kind: "advance", result: "fixed" };
      },
    });
    expect(await runNight({ ...t.env, limits: { ...limits, maxConsecutiveFailures: 2 }, handlers })).toBeNull();
    expect(listJobs(t.session.db).map((j) => j.status)).toEqual(["done", "done"]);
    expect(t.sleeps).toEqual([30 * MIN]);
    expect(outcomes(t.log(), "paused")[0]?.detail).toMatchObject({ reason: expect.stringContaining("circuit breaker") });
  });

  it("respects maxCooldowns and then stops with a reason", async () => {
    const t = setup();
    for (const key of ["a", "b", "c"]) enqueue(t.session.db, t.session.run.id, newJob(key));
    const handlers = makeHandlers({ fix: async () => Promise.reject(new Error("still down")) });
    const reason = await runNight({ ...t.env, limits: { ...limits, maxCooldowns: 2 }, handlers });
    expect(reason).toContain("circuit breaker");
    expect(reason).toContain("gave up after 2 cool-downs");
    expect(t.sleeps).toHaveLength(2);
  });
});

describe("deadline and stop signal", () => {
  it("a deadline cuts a pause short and ends the run", async () => {
    const deadline = new Date(START.getTime() + 5 * MIN);
    const t = setup({ deadline });
    enqueue(t.session.db, t.session.run.id, newJob("a"));
    const handlers = makeHandlers({ fix: async () => Promise.reject(new PlanLimitError("usage limit", new Date(START.getTime() + 3 * 60 * MIN))) });
    expect(await runNight({ ...t.env, handlers })).toBe("deadline reached");
    expect(t.sleeps).toEqual([5 * MIN]);
    expect(getJob(t.session.db, 1)?.status).not.toBe("failed");
  });

  it("an abort signal interrupts the sleep promptly", async () => {
    const controller = new AbortController();
    const t = setup({ signal: controller.signal }, () => controller.signal.aborted);
    enqueue(t.session.db, t.session.run.id, newJob("a"));
    const { abortableSleep } = await import("../../src/runner/cooldown.js");
    const handlers = makeHandlers({ fix: async () => Promise.reject(new PlanLimitError("plan limit")) });
    const began = Date.now();
    setTimeout(() => controller.abort(), 20);
    const reason = await runNight({ ...t.env, sleep: abortableSleep, handlers });
    expect(reason).toBe("stop requested");
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

describe("waiting for new work", () => {
  it("with a deadline, an empty queue sleeps, scouts again and stops at the deadline", async () => {
    const deadline = new Date(START.getTime() + 50 * MIN);
    const scout = vi.fn(async () => undefined);
    const t = setup({ deadline, scout });
    expect(await runNight(t.env)).toBe("deadline reached");
    expect(t.sleeps).toEqual([20 * MIN, 20 * MIN, 10 * MIN]);
    expect(scout).toHaveBeenCalledTimes(2);
    const idle = outcomes(t.log(), "idle");
    expect(idle).toHaveLength(3);
    expect(idle[0]?.detail).toEqual({ nextScoutAt: new Date(START.getTime() + 20 * MIN).toISOString() });
  });

  it("works on jobs that the new scout queued", async () => {
    const deadline = new Date(START.getTime() + 30 * MIN);
    const t = setup({ deadline });
    const scout = vi.fn(async () => {
      enqueue(t.session.db, t.session.run.id, newJob("late"));
    });
    expect(await runNight({ ...t.env, scout })).toBe("deadline reached");
    expect(listJobs(t.session.db).map((j) => j.status)).toEqual(["done"]);
  });

  it("without a deadline, an empty queue ends the run", async () => {
    const t = setup();
    expect(await runNight(t.env)).toBeNull();
    expect(t.sleeps).toEqual([]);
  });
});
