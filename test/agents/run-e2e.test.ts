import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildHandlers } from "../../src/cli-run.js";
import type { Config } from "../../src/config.js";
import { RunLog, readRunLog } from "../../src/log/runlog.js";
import { runQueue } from "../../src/runner/job-runner.js";
import { withStepRetry } from "../../src/runner/step-retry.js";
import type { ScanExec } from "../../src/sonar/scanner.js";
import type { SonarClient } from "../../src/sonar/client.js";
import type { SonarIssue } from "../../src/sonar/types.js";
import { enqueue, getJob } from "../../src/state/queue.js";
import { startOrResumeRun } from "../../src/state/runs.js";
import { writeFileSync } from "node:fs";
import { useOrigin } from "../git/helpers.js";
import { newJob, useTempDb } from "../state/helpers.js";

const issue: SonarIssue = {
  key: "AZ123456789", rule: "python:S1128", component: "Proj:a.py", project: "Proj", message: "Remove this import", hash: "h1", line: 1, impacts: [],
};

describe("moonlighter run, end to end in dry-run", () => {
  const ctx = useTempDb();
  const o = useOrigin();
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "moonlighter-e2e-"));
  });
  afterEach(() => rmSync(scratch, { recursive: true, force: true }));

  it("takes a queued job through all five steps and ends done with a dry-run PR", async () => {
    const { run } = startOrResumeRun(ctx.db);
    const job = enqueue(ctx.db, run.id, newJob(issue.key, 1, { rule: issue.rule, file: "a.py", line: 1, message: issue.message }));
    const log = new RunLog(join(scratch, "run.jsonl"), run.id);
    const config = {
      target: { workDir: o.workDir, githubRepo: "own/repo", baseBranch: "main", setupCommand: "", testCommand: "true", sonarProjectKey: "Proj", sonarHost: "https://sonarcloud.io" },
      tirion: { command: resolve("test/fixtures/fake-tirion.mjs"), timeoutSeconds: 30 },
      limits: { maxFixesPerNight: 5, maxAttemptsPerIssue: 2, maxDiffLines: 60, maxTokensPerAgentCall: 5000 },
      model: { id: "scripted" },
      dryRun: true,
      sonarToken: "T",
      sonarOrganization: "org",
    } as unknown as Config;
    const model = scriptedModel({ honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 1000 }, turns: ["Removed the unused import."] });
    config.model.id = model.id;
    const exec: ScanExec = async (_f, args) => {
      const wd = args.find((a) => a.startsWith("-Dsonar.working.directory="))!.split("=")[1]!;
      writeFileSync(join(wd, "report-task.txt"), "ceTaskId=CE1\n");
      return { exitCode: 0, stderr: "" };
    };
    const client = {
      showRule: async () => ({ key: issue.rule, name: "Unused imports", description: "Remove them." }),
      searchIssuesByKeys: async () => [issue],
      searchOpenIssues: async (key: string) => (key === "Proj" ? [issue] : []),
      ceTask: async () => ({ status: "SUCCESS", analysisId: "an" }),
    } as unknown as SonarClient;
    const handlers = withStepRetry(
      buildHandlers(config, { db: ctx.db, run, log, resumed: false }, client, {
        cloneUrl: o.bare,
        providers: [model],
        tirionEnv: { FAKE_MODE: "ok" },
        verifier: { exec, sleep: async () => {}, scannerRoot: join(scratch, "scanner") },
      }),
    );
    const out = await runQueue(ctx.db, log, handlers, { maxAttemptsPerIssue: 2, maxJobs: 5 });
    expect(out).toMatchObject({ processed: 1, stopReason: null });
    const done = getJob(ctx.db, job.id)!;
    expect(done.status).toBe("done");
    expect(Object.keys(done.results)).toEqual(["fix", "test", "scan", "decide", "open_pr"]);
    expect(done.results.test).toMatchObject({ passed: true });
    expect(done.results.scan).toMatchObject({ targetStillPresent: false, newIssues: [], ceTaskId: "CE1" });
    expect(done.results.decide).toMatchObject({ verdict: "accepted" });
    expect(done.results.open_pr).toMatchObject({ dryRun: true, branch: done.branch });
    expect(done.prUrl).toBeNull();
    expect(readRunLog(join(scratch, "run.jsonl")).some((e) => e.outcome === "dry_run")).toBe(true);
  });
});
