import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportCommand } from "../../src/cli-report.js";
import { reportQuietly, runCommand } from "../../src/cli-run.js";
import { RunLog, readRunLog } from "../../src/log/runlog.js";
import { openDb } from "../../src/state/db.js";
import { bootSession } from "../../src/runner/session.js";
import type { SonarClient } from "../../src/sonar/client.js";
import { enqueue } from "../../src/state/queue.js";
import { getRun, startOrResumeRun } from "../../src/state/runs.js";
import { useOrigin } from "../git/helpers.js";
import { newJob } from "../state/helpers.js";
import { buildFixture, reportConfig } from "./report-helpers.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "moonlighter-report-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const origin = useOrigin();
const paths = () => ({ stateDb: join(dir, "state.db"), logDir: join(dir, "runs") });
const runConfig = () => {
  const base = reportConfig({ paths: paths() });
  return { ...base, target: { ...base.target, workDir: origin.workDir } };
};

function onlyRunId(): string {
  const db = openDb(paths().stateDb);
  const id = (db.prepare("SELECT id FROM runs").get() as { id: string }).id;
  db.close();
  return id;
}

const failingClient = (gate = "OK") =>
  ({
    searchOpenIssues: async () => [{ key: "AZ1", rule: "ts:S1", component: "Proj:a.ts", project: "Proj", message: "m", impacts: [], line: 1 }],
    searchHotspotsToReview: async () => [],
    qualityGateStatus: vi.fn(async () => gate),
    showRule: async () => {
      throw new Error("rule lookup exploded");
    },
  }) as unknown as SonarClient;

describe("moonlighter run and the reporter", () => {
  it("writes the report when the circuit breaker stops the run", async () => {
    const reportPath = join(dir, "MORNING_REPORT.md");
    const client = failingClient("OK");
    const config = runConfig();
    const out = await runCommand(config, {}, { client, cloneUrl: origin.bare, reportPath, stepRetryDelayMs: 0 });
    expect(out).toContain("circuit breaker");
    const md = readFileSync(reportPath, "utf8");
    expect(md).toContain("# 🌙 Moonlighter morning report");
    expect(md).toContain("Stopped early: circuit breaker: 1 jobs failed in a row");
    expect(md).toContain("rule lookup exploded");
    expect(md).toContain("✅ OK → ✅ OK");
    const db = openDb(config.paths.stateDb);
    expect(getRun(db, onlyRunId())).toMatchObject({ status: "stopped", gateAfter: "OK" });
    db.close();
  });

  it("never lets a reporter failure break the end of the run", async () => {
    const reportPath = join(dir, "no", "such", "dir", "MORNING_REPORT.md");
    const deps = { client: failingClient(), cloneUrl: origin.bare, reportPath, stepRetryDelayMs: 0 };
    await expect(runCommand(runConfig(), {}, deps)).resolves.toContain("stopped");
    expect(existsSync(reportPath)).toBe(false);
    const log = readRunLog(join(dir, "runs", `${onlyRunId()}.jsonl`));
    expect(log.find((e) => e.agent === "reporter" && e.outcome === "error")).toBeDefined();
    expect(log.some((e) => e.step === "run" && e.outcome === "stopped")).toBe(true);
  });

  it("reportQuietly swallows errors from a broken session", async () => {
    const config = reportConfig({ paths: paths() });
    const session = bootSession({ dbPath: config.paths.stateDb, logDir: config.paths.logDir });
    session.db.close();
    await expect(reportQuietly(config, { ...session, log: { write: () => { throw new Error("log gone"); } } as unknown as RunLog }, null)).resolves.toBeUndefined();
  });
});

describe("moonlighter report", () => {
  function seed(): { runId: string } {
    const config = paths();
    const db = openDb(config.stateDb);
    const ctx = { db, dir } as never;
    const first = buildFixture(ctx);
    db.close();
    // The fixture's own log sits in `dir`; give the command a log in logDir to read.
    const log = new RunLog(join(config.logDir, `${first.runId}.jsonl`), first.runId);
    log.write({ agent: "scout", jobId: null, step: "scan_issues", outcome: "ok", durationMs: null, detail: { found: 9 } });
    return { runId: first.runId };
  }

  it("rewrites the report for the latest run without calling Sonar", async () => {
    const { runId } = seed();
    const outPath = join(dir, "R.md");
    const msg = await reportCommand(reportConfig({ paths: paths() }), {}, { outPath });
    expect(msg).toContain(runId);
    expect(readFileSync(outPath, "utf8")).toContain("Fixed 2 of 9 issues");
  });

  it("asks Sonar for a missing gate only with a client (--refresh-gate)", async () => {
    const config = paths();
    const db = openDb(config.stateDb);
    const { run } = startOrResumeRun(db);
    enqueue(db, run.id, newJob("a"));
    db.close();
    const client = { qualityGateStatus: vi.fn(async () => "OK" as const) };
    await reportCommand(reportConfig({ paths: config }), { refreshGate: true }, { outPath: join(dir, "R.md"), client });
    expect(client.qualityGateStatus).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, "R.md"), "utf8")).toContain("n/a → ✅ OK");
  });

  it("selects a run by id and rejects unknown ones", async () => {
    const { runId } = seed();
    const cfg = reportConfig({ paths: paths() });
    await expect(reportCommand(cfg, { run: "run-nope" }, { outPath: join(dir, "R.md") })).rejects.toThrow("Run not found");
    await expect(reportCommand(cfg, { run: runId }, { outPath: join(dir, "R.md") })).resolves.toContain(runId);
  });

  it("explains when nothing has run yet", async () => {
    await expect(reportCommand(reportConfig({ paths: paths() }), {}, { outPath: join(dir, "R.md") })).rejects.toThrow("No runs recorded");
  });
});
