import { describe, expect, it, vi } from "vitest";
import { applyFlags, buildShouldStop, installStopFlag, parseUntil, requeueOnFreshRun, runFlags, tirionEnvFrom } from "../../src/cli-run.js";
import { enqueue, finishJob, getJob } from "../../src/state/queue.js";
import { addUsage, startOrResumeRun } from "../../src/state/runs.js";
import { newJob, useTempDb } from "../state/helpers.js";

describe("buildShouldStop", () => {
  const ctx = useTempDb();
  const limits = { budgetTokens: 1000, budgetUsd: 2 };
  const make = (over: Partial<Parameters<typeof buildShouldStop>[0]> = {}) => {
    const { run } = startOrResumeRun(ctx.db);
    return { run, stop: buildShouldStop({ db: ctx.db, runId: run.id, limits, deadline: null, stopRequested: () => false, ...over }) };
  };

  it("keeps going under budget", () => expect(make().stop()).toBeNull());

  it("stops at the token budget", () => {
    const { run, stop } = make();
    addUsage(ctx.db, run.id, 1000, 0);
    expect(stop()).toBe("token budget reached");
  });

  it("stops at the cost budget", () => {
    const { run, stop } = make();
    addUsage(ctx.db, run.id, 1, 2);
    expect(stop()).toBe("cost budget reached");
  });

  it("stops at the deadline", () => {
    let now = new Date("2026-12-21T06:59:00");
    const { stop } = make({ deadline: new Date("2026-12-21T07:00:00"), now: () => now });
    expect(stop()).toBeNull();
    now = new Date("2026-12-21T07:00:00");
    expect(stop()).toBe("deadline reached");
  });

  it("stops when requested", () => {
    let requested = false;
    const { stop } = make({ stopRequested: () => requested });
    requested = true;
    expect(stop()).toBe("stop requested");
  });
});

describe("requeueOnFreshRun", () => {
  const ctx = useTempDb();
  const setup = (resumed: boolean) => {
    const { run } = startOrResumeRun(ctx.db);
    const job = enqueue(ctx.db, run.id, newJob("a"));
    finishJob(ctx.db, job.id, "failed", "boom");
    const log = { write: vi.fn() };
    return { job, log, session: { db: ctx.db, log, resumed } as never };
  };

  it("requeues failed jobs on a fresh run and logs it", () => {
    const t = setup(false);
    expect(requeueOnFreshRun(t.session)).toBe(1);
    expect(getJob(ctx.db, t.job.id)).toMatchObject({ status: "queued", step: "fix", stepStartedAt: null, lastReason: "boom" });
    expect(t.log.write).toHaveBeenCalledWith(expect.objectContaining({ outcome: "requeued", detail: { count: 1 } }));
  });

  it("leaves failed jobs alone on a resumed run", () => {
    const t = setup(true);
    expect(requeueOnFreshRun(t.session)).toBe(0);
    expect(getJob(ctx.db, t.job.id)?.status).toBe("failed");
    expect(t.log.write).not.toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("parseUntil picks the next local occurrence", () => {
    const now = new Date("2026-12-20T23:00:00");
    expect(parseUntil("07:00", now)).toEqual(new Date("2026-12-21T07:00:00"));
    expect(parseUntil("23:30", now)).toEqual(new Date("2026-12-20T23:30:00"));
    expect(parseUntil("23:00", now)).toEqual(new Date("2026-12-21T23:00:00"));
    expect(() => parseUntil("7pm", now)).toThrow("HH:MM");
    expect(() => parseUntil("25:00", now)).toThrow("HH:MM");
  });

  it("installStopFlag sets on a signal and removes its listeners", () => {
    const handlers = new Map<string, () => void>();
    const proc = { on: (s: string, h: () => void) => void handlers.set(s, h), off: (s: string) => void handlers.delete(s) } as never;
    const flag = installStopFlag(proc);
    expect(flag.isStopped()).toBe(false);
    handlers.get("SIGTERM")?.();
    expect(flag.isStopped()).toBe(true);
    flag.dispose();
    expect(handlers.size).toBe(0);
  });

  it("tirionEnvFrom passes provider settings but never the Sonar or GitHub tokens", () => {
    expect(tirionEnvFrom({ PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "k", SONAR_TOKEN: "s", GITHUB_TOKEN: "g", OTHER: "o", TIRION_X: undefined })).toEqual({
      PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "k",
    });
  });

  it("applyFlags and runFlags override config", () => {
    const cfg = { dryRun: true, limits: { maxFixesPerNight: 10, budgetUsd: 1 } } as never;
    expect(applyFlags(cfg, {})).toMatchObject({ dryRun: true, limits: { maxFixesPerNight: 10 } });
    expect(applyFlags(cfg, { dryRun: false, maxFixes: 2 })).toMatchObject({ dryRun: false, limits: { maxFixesPerNight: 2, budgetUsd: 1 } });
    expect(runFlags({ "max-fixes": "3", "no-dry-run": true, until: "07:00" })).toEqual({ maxFixes: 3, dryRun: false, until: "07:00" });
    expect(runFlags({ "dry-run": true })).toEqual({ dryRun: true });
    expect(() => runFlags({ "max-fixes": "0" })).toThrow("positive integer");
    expect(() => runFlags({ "dry-run": true, "no-dry-run": true })).toThrow("together");
  });
});
