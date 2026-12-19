import { describe, expect, it } from "vitest";
import { collectReport, renderReport } from "../../src/agents/reporter.js";
import { SIMULATED_JOBS, simulateHandlers, simulateScout } from "../../src/agents/simulate.js";
import { buildShouldStop, runFlags } from "../../src/cli-run.js";
import { readRunLog } from "../../src/log/runlog.js";
import { runNight } from "../../src/runner/night.js";
import { bootSession, endSession } from "../../src/runner/session.js";
import { listJobs } from "../../src/state/queue.js";
import { useTempDb } from "../state/helpers.js";

const ctx = useTempDb();

describe("simulation", () => {
  it("seeds idempotently, runs every job to done, and marks the log and report as simulated", async () => {
    const session = bootSession({ dbPath: ctx.path, logDir: `${ctx.dir}/logs`, startDetail: { simulated: true } });
    const scout = () => simulateScout({ db: session.db, runId: session.run.id, log: session.log });
    await scout();
    await scout();
    expect(listJobs(session.db)).toHaveLength(SIMULATED_JOBS);
    const sleeps: number[] = [];
    const shouldStop = buildShouldStop({ db: session.db, runId: session.run.id, limits: { budgetTokens: 1e9, budgetUsd: 1e9 }, deadline: null, stopRequested: () => false });
    const handlers = simulateHandlers({ stepMs: 7, sleep: async (ms) => void sleeps.push(ms) });
    const limits = { maxAttemptsPerIssue: 2, maxFixesPerNight: 10, maxConsecutiveFailures: 3, maxCooldowns: 1, cooldownMinutes: 1, idlePollMinutes: 1 };
    const reason = await runNight({ db: session.db, log: session.log, runId: session.run.id, handlers, limits, deadline: null, shouldStop, scout, now: () => new Date(), sleep: async () => undefined });
    expect(reason).toBeNull();
    expect(listJobs(session.db).every((j) => j.status === "done")).toBe(true);
    expect(sleeps).toHaveLength(SIMULATED_JOBS * 5);
    endSession(session, "finished", null);
    const logPath = `${ctx.dir}/logs/${session.run.id}.jsonl`;
    expect(readRunLog(logPath).find((e) => e.step === "run" && e.outcome === "started")?.detail).toEqual({ simulated: true });
    expect(renderReport(collectReport(session.db, session.run.id, logPath))).toContain("(simulation)");
  });
});

describe("runFlags", () => {
  it("parses --simulate and --step-ms", () => {
    expect(runFlags({ simulate: true, "step-ms": "50" })).toEqual({ simulate: true, stepMs: 50 });
    expect(() => runFlags({ "step-ms": "0" })).toThrow("--step-ms");
  });
});
