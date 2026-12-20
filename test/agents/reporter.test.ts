import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { describe, expect, it, vi } from "vitest";
import { collectReport, formatDuration, plain, redact, renderReport, summarize, writeReport } from "../../src/agents/reporter.js";
import type { ReportData, ReportJob } from "../../src/agents/reporter.js";
import { readRunLog } from "../../src/log/runlog.js";
import { getRun } from "../../src/state/runs.js";
import { useTempDb } from "../state/helpers.js";
import { buildFixture, reportConfig } from "./report-helpers.js";

const SONAR = "https://sonarcloud.io/project/issues?id=Proj";

describe("collectReport", () => {
  const ctx = useTempDb();

  it("groups a crafted night correctly", () => {
    const { runId, logPath } = buildFixture(ctx);
    const d = collectReport(ctx.db, runId, logPath);
    expect(d.run).toMatchObject({ id: runId, status: "finished", stopReason: null, restarts: 1, gateBefore: "ERROR", gateAfter: "OK", tokens: 1234, costUsd: 0.42 });
    expect(d.fixed.map((j) => j.issueKey)).toEqual(["A1", "B2"]);
    expect(d.fixed[0]).toMatchObject({ prUrl: "https://github.com/own/repo/pull/12", explanation: "Removed the unused import.", dryRun: false });
    expect(d.fixed[1]).toMatchObject({ prUrl: null, dryRun: true, branch: "moonlighter/B2", attempts: 1 });
    expect(d.rejectedThenFixed.map((j) => j.issueKey)).toEqual(["B2"]);
    expect(d.needsHuman).toMatchObject([{ issueKey: "C3", reason: "rejected twice: new issue introduced" }]);
    expect(d.failed).toMatchObject([{ issueKey: "D4", reason: "Tirion failed: timed out" }]);
    expect(d.skipped).toEqual([{ reason: "rule on deny list: python:S1135", count: 2 }]);
    expect(d.skippedCount).toBe(2);
    expect(d.hotspots).toMatchObject([{ issueKey: "G7", rule: "typescript:S5332" }]);
    expect(d.queued).toBe(2);
  });

  it("reads the scout summary and the heartbeats from the log", () => {
    const { runId, logPath } = buildFixture(ctx);
    const d = collectReport(ctx.db, runId, logPath);
    expect(d.found).toBe(27);
    expect(d.heartbeats).toBe(5);
    expect(d.longestGapMs).toBe(30 * 60 * 1000);
    expect(d.restartTimes).toEqual(["2026-12-20T23:40:10.000Z"]);
    expect(d.lastEntryAt).toBe("2026-12-20T23:40:10.000Z");
  });

  it("leaves out jobs from other nights", () => {
    const { runId, logPath } = buildFixture(ctx);
    const d = collectReport(ctx.db, runId, logPath);
    expect([...d.fixed, ...d.failed].some((j) => j.issueKey === "OLD")).toBe(false);
  });

  it("works with no log and with a run that has not ended", () => {
    const { runId } = buildFixture(ctx);
    const d = collectReport(ctx.db, runId, join(ctx.dir, "missing.jsonl"), { sonarUrl: SONAR });
    expect(d).toMatchObject({ found: null, heartbeats: 0, longestGapMs: null, lastEntryAt: null, sonarUrl: SONAR });
  });

  it("treats a running run as ending now when told so", () => {
    const { runId, logPath } = buildFixture(ctx);
    ctx.db.prepare("UPDATE runs SET status = 'running', ended_at = NULL WHERE id = ?").run(runId);
    const open = collectReport(ctx.db, runId, logPath);
    expect(open.run).toMatchObject({ status: "running", endedAt: null });
    const closing = collectReport(ctx.db, runId, logPath, { ending: { stopReason: "deadline reached" }, now: () => new Date("2026-12-21T05:00:00.000Z") });
    expect(closing.run).toMatchObject({ status: "stopped", stopReason: "deadline reached", endedAt: "2026-12-21T05:00:00.000Z" });
  });

  it("throws for an unknown run", () => {
    expect(() => collectReport(ctx.db, "nope", join(ctx.dir, "x.jsonl"))).toThrow("Run not found");
  });
});

describe("renderReport", () => {
  const ctx = useTempDb();
  const data = (opts: { gateAfter?: string | null } = {}): ReportData => {
    const { runId, logPath } = buildFixture(ctx, opts);
    return collectReport(ctx.db, runId, logPath, { sonarUrl: SONAR });
  };

  it("shows the headline, the quote and the at-a-glance table", () => {
    const d = data();
    const md = renderReport(d, "A quiet night with two good fixes.");
    expect(md).toContain("# 🌙 Moonlighter morning report");
    expect(md).toContain(`\`${d.run.id}\``);
    expect(md).toContain("**Fixed 2 of 27 issues while you slept. 2 need you.**");
    expect(md).toContain("> A quiet night with two good fixes.");
    expect(md).toContain("(7h 12m)");
    expect(md).toContain("| Restarts survived | 1 |");
    expect(md).toContain("| Quality gate | ❌ ERROR → ✅ OK |");
    expect(md).toContain("27 found · 2 fixed · 1 needs human · 1 failed · 3 skipped · 2 left in queue");
    expect(md).toContain("1,234 tokens · ≈ $0.42");
  });

  it("lists fixes with PR links, dry runs and retries", () => {
    const md = renderReport(data());
    expect(md).toContain("## ✅ Fixed (2)");
    expect(md).toContain("- [PR #12](https://github.com/own/repo/pull/12): Removed the unused import. · `ts:S1128` at `src/a.ts:3`");
    expect(md).toContain("- dry run: branch `moonlighter/B2`: Extracted a helper. · `ts:S4144` at `src/b.ts:40` (accepted on 2nd attempt)");
  });

  it("puts Needs you before Skipped, with reasons", () => {
    const md = renderReport(data());
    expect(md).toContain("## 🙋 Needs you (2)");
    expect(md).toContain("- `ts:S3776` at `src/c.ts:8`: rejected twice: new issue introduced");
    expect(md).toContain("- `ts:S1481` at `src/d.ts:2`: failed: Tirion failed: timed out");
    expect(md.indexOf("## 🙋 Needs you")).toBeLessThan(md.indexOf("## ⏭️ Skipped on purpose"));
    expect(md).toContain("## ⏭️ Skipped on purpose (3)");
    expect(md).toContain("- rule on deny list: python:S1135 ×2");
    expect(md).toContain("- 🔒 Security hotspots ×1, left for a human: `typescript:S5332` at `src/h.ts:9`");
  });

  it("describes the night and links the log and the project", () => {
    const md = renderReport(data());
    expect(md).toContain("- Queue empty: nothing left to try.");
    expect(md).toContain("- 5 heartbeats logged.");
    expect(md).toContain("- Longest silent gap: 30m 00s.");
    expect(md).toContain("- Survived 1 restart (resumed at ");
    expect(md).toContain("[runs/");
    expect(md).toContain(`[SonarQube project](${SONAR})`);
  });

  it("stays short for a typical night", () => {
    expect(renderReport(data(), "x").split("\n").length).toBeLessThan(70);
  });

  it("words the headline for 0, 1 and many fixes", () => {
    const d = data();
    const none = { ...d, fixed: [], needsHuman: [], failed: [] };
    expect(renderReport(none)).toContain("**Nothing fixed this time (0 of 27 issues).**");
    const one = { ...none, fixed: d.fixed.slice(0, 1) };
    expect(renderReport(one)).toContain("**Fixed 1 of 27 issues while you slept.**");
    expect(renderReport({ ...one, needsHuman: d.needsHuman })).toContain("**Fixed 1 of 27 issues while you slept. 1 needs you.**");
    expect(renderReport({ ...one, found: null })).toContain("**Fixed 1 issue while you slept.**");
    expect(renderReport({ ...none, fixed: d.fixed.slice(1) })).toContain("(dry run: no PRs opened)");
  });

  it("omits empty sections but always keeps At a glance", () => {
    const empty: ReportData = { ...data(), fixed: [], rejectedThenFixed: [], needsHuman: [], failed: [], skipped: [], skippedCount: 0, hotspots: [], queued: 0 };
    const md = renderReport(empty);
    expect(md).toContain("## At a glance");
    for (const gone of ["## ✅ Fixed", "## 🙋 Needs you", "## ⏭️ Skipped on purpose"]) expect(md).not.toContain(gone);
    expect(md).toContain("## 🌙 How the night went");
  });

  it("mentions pacing only when it is set", () => {
    const d = data();
    expect(renderReport({ ...d, paceMinutes: 20 })).toContain("- Paced: at least 20 min between fixes");
    expect(renderReport({ ...d, paceMinutes: 0 })).not.toContain("Paced:");
  });

  it("shows an unfinished run honestly and handles a missing gate", () => {
    const d = data({ gateAfter: null });
    const open = { ...d, run: { ...d.run, status: "running" as const, endedAt: null, gateAfter: null } };
    const md = renderReport(open);
    expect(md).toContain("not ended (last activity ");
    expect(md).toContain("The run has not ended");
    expect(md).toContain("❌ ERROR → n/a");
  });

  it("explains an early stop and lists at most five hotspots", () => {
    const d = data();
    const spot = (n: number): ReportJob => ({ ...(d.hotspots[0] as ReportJob), id: 100 + n, file: `src/h${n}.ts` });
    const many = { ...d, run: { ...d.run, stopReason: "circuit breaker: 3 jobs failed in a row" }, hotspots: [1, 2, 3, 4, 5, 6, 7].map(spot) };
    const md = renderReport(many);
    expect(md).toContain("- Stopped early: circuit breaker: 3 jobs failed in a row");
    expect(md).toContain("Security hotspots ×7");
    expect(md).toContain(", +2 more");
    expect(md).not.toContain("src/h6.ts");
  });

  it("never prints secrets", () => {
    const d = data();
    const leaky = { ...d, failed: [{ ...(d.failed[0] as ReportJob), reason: "push failed token=abc123 with ghp_abcdefghijklmnop1234 and Bearer sekret" }] };
    const md = renderReport(leaky);
    for (const secret of ["abc123", "ghp_abcdefghijklmnop1234", "sekret"]) expect(md).not.toContain(secret);
    expect(md).toContain("[redacted]");
  });
});

describe("text helpers", () => {
  it("redacts credentials and flattens text", () => {
    expect(redact("key sk-abcdefghijklmnop and squ_abcdefghijklmnop1")).toBe("key [redacted] and [redacted]");
    expect(plain("a\n  b   c", 50)).toBe("a b c");
    expect(plain("abcdefghij", 5)).toBe("abcd…");
  });

  it("formats durations", () => {
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(125_000)).toBe("2m 05s");
    expect(formatDuration(7 * 3600_000 + 12 * 60_000)).toBe("7h 12m");
  });
});

describe("summarize", () => {
  const ctx = useTempDb();
  const cfg = (id: string) => ({ model: { id }, limits: { maxTokensPerAgentCall: 5000 } }) as never;
  const scripted = (turn: string | Error) => scriptedModel({ honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 1000 }, turns: [turn] });
  const dataOf = (): ReportData => {
    const { runId, logPath } = buildFixture(ctx);
    return collectReport(ctx.db, runId, logPath);
  };

  it("returns one clean sentence from the model", async () => {
    const model = scripted('"Two fixes landed and two things need you."\nExtra line');
    expect(await summarize(dataOf(), cfg(model.id), [model])).toBe("Two fixes landed and two things need you.");
  });

  it("returns null when the model is unavailable, and the report still renders", async () => {
    const model = scripted(new Error("no key"));
    const d = dataOf();
    const line = await summarize(d, cfg(model.id), [model]);
    expect(line).toBeNull();
    expect(renderReport(d, line)).toContain("## At a glance");
    expect(await summarize(d, cfg("bogus:none"))).toBeNull();
  });
});

describe("writeReport", () => {
  const ctx = useTempDb();

  it("fills the gate once, writes atomically and logs", async () => {
    const { runId, logPath } = buildFixture(ctx, { gateAfter: null });
    const client = { qualityGateStatus: vi.fn(async () => "WARN" as const) };
    const outPath = join(ctx.dir, "MORNING_REPORT.md");
    const opts = { db: ctx.db, runId, logPath, outPath, cfg: reportConfig(), client };
    await writeReport(opts);
    await writeReport(opts);
    expect(client.qualityGateStatus).toHaveBeenCalledTimes(1);
    expect(client.qualityGateStatus).toHaveBeenCalledWith("Proj");
    expect(getRun(ctx.db, runId)?.gateAfter).toBe("WARN");
    const text = readFileSync(outPath, "utf8");
    expect(text).toContain("❌ ERROR → ⚠️ WARN");
    expect(text).toContain("[SonarQube project](https://sonarcloud.io/project/issues?id=Proj)");
    expect(readdirSync(ctx.dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const written = readRunLog(logPath).filter((e) => e.agent === "reporter");
    expect(written).toMatchObject([
      { step: "write_report", outcome: "ok", detail: { path: outPath } },
      { step: "write_report", outcome: "ok" },
    ]);
  });

  it("still writes when the gate cannot be fetched, and logs why", async () => {
    const { runId, logPath } = buildFixture(ctx, { gateAfter: null });
    const client = { qualityGateStatus: async () => Promise.reject(new Error("503 token=hunter2")) };
    const outPath = join(ctx.dir, "out.md");
    await writeReport({ db: ctx.db, runId, logPath, outPath, cfg: reportConfig(), client });
    expect(existsSync(outPath)).toBe(true);
    const entry = readRunLog(logPath).find((e) => e.step === "fetch_gate");
    expect(entry).toMatchObject({ outcome: "error" });
    expect(JSON.stringify(entry)).not.toContain("hunter2");
  });

  it("leaves no temp file behind when the write fails", async () => {
    const { runId, logPath } = buildFixture(ctx);
    const outPath = join(ctx.dir, "missing-dir", "r.md");
    await expect(writeReport({ db: ctx.db, runId, logPath, outPath, cfg: reportConfig() })).rejects.toThrow();
    expect(existsSync(outPath)).toBe(false);
  });
});
