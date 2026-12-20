import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyIssue, hotspotToJob, rankIssue, runScout, severityWeight, toNewJob } from "../../src/agents/scout.js";
import type { ScoutDeps, ScoutPolicy } from "../../src/agents/scout.js";
import { RunLog, readRunLog } from "../../src/log/runlog.js";
import type { SonarHotspot, SonarIssue } from "../../src/sonar/types.js";
import { getRun, setGate, startOrResumeRun } from "../../src/state/runs.js";
import { listJobs } from "../../src/state/queue.js";
import { useTempDb } from "../state/helpers.js";

const policy: ScoutPolicy = { denyRules: ["python:S1135"], allowRules: [], skipSecurity: true, maxEffortMinutes: 30 };
const mk = (over: Partial<SonarIssue> = {}): SonarIssue => ({
  key: "k1", rule: "python:S1481", component: "p:src/a.py", project: "p", message: "m",
  impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "MEDIUM" }], effort: "5min", ...over,
});

describe("ranking", () => {
  it("weights severities", () => {
    const w = (s: string) => severityWeight([{ softwareQuality: "X", severity: s }]);
    expect([w("BLOCKER"), w("HIGH"), w("MEDIUM"), w("LOW"), w("INFO"), w("???")]).toEqual([5, 4, 3, 2, 1, 1]);
    expect(severityWeight([])).toBe(1);
    expect(severityWeight([{ softwareQuality: "X", severity: "LOW" }, { softwareQuality: "Y", severity: "HIGH" }])).toBe(4);
  });

  it("ranks severity first then easier", () => {
    const high = mk({ impacts: [{ softwareQuality: "M", severity: "HIGH" }], effort: "20min" });
    const medEasy = mk({ effort: "1min" });
    expect(rankIssue(high)).toBe(380);
    expect(rankIssue(medEasy)).toBe(299);
    expect(rankIssue(high)).toBeGreaterThan(rankIssue(medEasy));
    expect(rankIssue(mk({ effort: undefined }))).toBe(270);
    expect(rankIssue(mk({ effort: "1d" }))).toBe(201);
  });
});

describe("classifyIssue", () => {
  const sec = mk({ impacts: [{ softwareQuality: "SECURITY", severity: "HIGH" }] });
  it("applies rules in order", () => {
    expect(classifyIssue(sec, policy)).toEqual({ action: "skip", reason: "security issue: needs human review" });
    expect(classifyIssue(sec, { ...policy, skipSecurity: false }).action).toBe("enqueue");
    expect(classifyIssue(mk({ rule: "python:S1135" }), policy)).toEqual({ action: "skip", reason: "rule on deny list: python:S1135" });
    expect(classifyIssue(mk(), { ...policy, allowRules: ["python:S1"] })).toEqual({ action: "skip", reason: "rule not on allow list" });
    expect(classifyIssue(mk(), { ...policy, allowRules: ["python:S1481"] }).action).toBe("enqueue");
    expect(classifyIssue(mk({ effort: "45min" }), policy)).toEqual({
      action: "skip",
      reason: "estimated effort 45min is over the 30min limit for unattended fixes",
    });
    expect(classifyIssue(mk(), policy)).toEqual({ action: "enqueue", rank: 295 });
    expect(classifyIssue(mk({ effort: "30min" }), policy).action).toBe("enqueue");
  });

  it("security beats deny list", () => {
    const both = mk({ rule: "python:S1135", impacts: [{ softwareQuality: "SECURITY", severity: "LOW" }] });
    expect(classifyIssue(both, policy)).toMatchObject({ reason: "security issue: needs human review" });
  });
});

describe("mapping", () => {
  it("toNewJob", () => {
    const issue = mk({ line: 7, effort: "1h", impacts: [{ softwareQuality: "A", severity: "LOW" }, { softwareQuality: "B", severity: "HIGH" }] });
    expect(toNewJob(issue, 9)).toEqual({
      issueKey: "k1", rule: "python:S1481", file: "src/a.py", line: 7, severity: "HIGH", effort: 60, rank: 9, message: "m",
    });
    expect(toNewJob(mk({ impacts: [], effort: undefined }), 1)).toMatchObject({ severity: "INFO", effort: null, line: null });
  });
});

describe("runScout", () => {
  const ctx = useTempDb();
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "moonlighter-scout-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const hotspot: SonarHotspot = { key: "h1", component: "p:src/b.py", line: 3, message: "hs", ruleKey: "python:S2077", vulnerabilityProbability: "HIGH", status: "TO_REVIEW" };
  const issues = [
    mk({ key: "i1" }),
    mk({ key: "i2", rule: "python:S1135" }),
    mk({ key: "i3", effort: "2h" }),
  ];
  let gateCalls = 0;
  const client = {
    searchOpenIssues: async () => issues,
    searchHotspotsToReview: async () => [hotspot],
    qualityGateStatus: async () => (++gateCalls === 1 ? ("ERROR" as const) : ("OK" as const)),
  };

  function deps(): ScoutDeps {
    const { run } = startOrResumeRun(ctx.db);
    const log = new RunLog(join(dir, "log.jsonl"), run.id);
    return {
      client, db: ctx.db, runId: run.id, log,
      config: {
        target: { repoPath: "r", workDir: "w", setupCommand: "", testCommand: "t", githubRepo: "o/r", baseBranch: "main", sonarProjectKey: "p", sonarHost: "h" },
        limits: { maxFixesPerNight: 1, maxAttemptsPerIssue: 2, maxDiffLines: 60, maxEffortMinutes: 30, budgetUsd: 1, budgetTokens: 1, maxTokensPerAgentCall: 1, maxConsecutiveFailures: 3, maxCooldowns: 6, cooldownMinutes: 30, idlePollMinutes: 20, minMinutesBetweenFixes: 0 },
        scout: { denyRules: ["python:S1135"], allowRules: [], skipSecurity: true },
      },
    };
  }

  it("enqueues, skips, records hotspots and the gate once; is idempotent", async () => {
    const d = deps();
    const summary = await runScout(d);
    expect(summary).toEqual({ found: 3, enqueued: 1, skipped: 2, hotspots: 1, gate: "ERROR" });
    const rows = () => listJobs(ctx.db).map((j) => [j.issueKey, j.status, j.lastReason]);
    const first = rows();
    expect(first).toEqual([
      ["i1", "queued", null],
      ["i2", "skipped", "rule on deny list: python:S1135"],
      ["i3", "skipped", "estimated effort 120min is over the 30min limit for unattended fixes"],
      ["h1", "skipped", "security hotspot: needs human review"],
    ]);
    const hs = listJobs(ctx.db).find((j) => j.issueKey === "h1")!;
    expect(hs).toMatchObject({ rule: "python:S2077", severity: "HIGH", effort: null, rank: 0, line: 3 });

    await runScout(d);
    expect(rows()).toEqual(first);
    expect(getRun(ctx.db, d.runId)?.gateBefore).toBe("ERROR");

    const log = readRunLog(join(dir, "log.jsonl"));
    const done = log.filter((e) => e.agent === "scout" && e.detail);
    expect(done[0]).toMatchObject({ step: "scan_issues", outcome: "ok", detail: summary });
  });

  it("does not overwrite a gate that is already set", async () => {
    const d = deps();
    setGate(ctx.db, d.runId, "before", "WARN");
    await runScout(d);
    expect(getRun(ctx.db, d.runId)?.gateBefore).toBe("WARN");
  });

  it("hotspotToJob handles a missing line", () => {
    const { line: _l, ...rest } = hotspot;
    expect(hotspotToJob(rest).line).toBeNull();
  });
});
