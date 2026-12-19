import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideStep, readEvidence, runTests, scanStep, testStep, verifyProjectKey } from "../../src/agents/verifier.js";
import type { VerifierDeps } from "../../src/agents/verifier.js";
import type { StepContext } from "../../src/runner/types.js";
import type { ScanExec } from "../../src/sonar/scanner.js";
import type { SonarIssue } from "../../src/sonar/types.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "moonlighter-verifier-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const issue = (key: string, project: string, over: Partial<SonarIssue> = {}): SonarIssue => ({
  key, rule: "python:S1128", component: `${project}:a.py`, project, message: "Remove import", hash: "h1", line: 1, impacts: [], ...over,
});

describe("runTests", () => {
  it("reports pass, fail with exit code, and a 2000-char tail", async () => {
    expect(await runTests("echo hi", dir)).toEqual({ passed: true, exitCode: 0, outputTail: "hi\n" });
    const fail = await runTests("echo one; echo err >&2; exit 3", dir);
    expect(fail).toMatchObject({ passed: false, exitCode: 3 });
    expect(fail.outputTail).toContain("one");
    expect(fail.outputTail).toContain("err");
    const long = await runTests("yes x | head -c 5000", dir);
    expect(long.outputTail).toHaveLength(2000);
  });

  it("marks a timeout as failed and hides the Sonar and GitHub tokens from the command", async () => {
    const slow = await runTests("sleep 5", dir, 100);
    expect(slow.passed).toBe(false);
    expect(slow.outputTail).toContain("timed out");
    process.env.SONAR_TOKEN = "S";
    try {
      expect((await runTests('echo "[$SONAR_TOKEN]"', dir)).outputTail).toBe("[]\n");
    } finally {
      delete process.env.SONAR_TOKEN;
    }
  });

  it("testStep advances even when tests fail", async () => {
    const step = testStep({ cfg: { target: { testCommand: "exit 1", workDir: dir } } } as never);
    expect(await step({} as StepContext)).toMatchObject({ kind: "advance", result: { passed: false, exitCode: 1 } });
  });
});

describe("scanStep", () => {
  const make = (afterIssues: SonarIssue[], baseline: SonarIssue[] = [issue("K1", "Proj")], original: SonarIssue[] = baseline) => {
    const searched: string[] = [];
    const exec: ScanExec = async (_f, args) => {
      const wd = args.find((a) => a.startsWith("-Dsonar.working.directory="))!.split("=")[1]!;
      writeFileSync(join(wd, "report-task.txt"), "ceTaskId=CE1\n");
      return { exitCode: 1, stderr: "" };
    };
    const deps: VerifierDeps = {
      cfg: { target: { workDir: dir, sonarProjectKey: "Proj", sonarHost: "https://sonarcloud.io" }, limits: {}, sonarToken: "T", sonarOrganization: "org" } as never,
      client: {
        searchIssuesByKeys: async () => original,
        searchOpenIssues: async (key: string) => { searched.push(key); return key === "Proj" ? baseline : afterIssues; },
        ceTask: async () => ({ status: "SUCCESS" }),
      },
      exec, sleep: async () => {}, scannerRoot: join(dir, "scanner"),
    };
    const ctx = { job: { id: 5, issueKey: "K1", rule: "python:S1128", file: "a.py", message: "Remove import" } } as StepContext;
    return { run: () => scanStep(deps)(ctx), searched };
  };

  it("names the scratch project and reports a clean fix", async () => {
    expect(verifyProjectKey({ target: { sonarProjectKey: "Proj" } } as never)).toBe("Proj-moonlighter-verify");
    const t = make([]);
    expect(await t.run()).toEqual({
      kind: "advance",
      result: { ceTaskId: "CE1", rule: "python:S1128", path: "a.py", targetStillPresent: false, newIssues: [], afterCount: 0, baselineCount: 1 },
    });
    expect(t.searched).toEqual(["Proj", "Proj-moonlighter-verify"]);
  });

  it("flags a surviving target (line shifted) and new issues", async () => {
    const moved = issue("V1", "Proj-moonlighter-verify", { line: 9 });
    const fresh = issue("V2", "Proj-moonlighter-verify", { rule: "python:S3776", hash: "h2", message: "complex", line: 4 });
    const out = await make([moved, fresh]).run();
    expect(out).toMatchObject({ result: { targetStillPresent: true, newIssues: [{ rule: "python:S3776", path: "a.py", line: 4, message: "complex" }], afterCount: 2 } });
  });

  it("falls back to the job fields when the original issue is gone", async () => {
    const out = await make([], [issue("K1", "Proj")], []).run();
    expect(out).toMatchObject({ result: { rule: "python:S1128", path: "a.py", targetStillPresent: false } });
  });
});

describe("decideStep", () => {
  const results = {
    test: { passed: true, exitCode: 0, outputTail: "" },
    scan: { rule: "r", path: "p", targetStillPresent: false, newIssues: [] },
    fix: { linesChanged: 2 },
  };
  const deps = { cfg: { limits: { maxDiffLines: 60 } } } as never;

  it("decides from job.results", async () => {
    expect(await decideStep(deps)({ job: { results } } as never)).toMatchObject({ kind: "advance", result: { verdict: "accepted" } });
    const bad = { ...results, test: { ...results.test, passed: false, exitCode: 1 } };
    expect(await decideStep(deps)({ job: { results: bad } } as never)).toMatchObject({ kind: "retry" });
  });

  it("rejects malformed or missing results", () => {
    expect(() => readEvidence({ ...results, scan: null })).toThrow('step "scan"');
    expect(() => readEvidence({ ...results, fix: { linesChanged: "x" } })).toThrow('step "fix"');
    expect(() => readEvidence({})).toThrow('step "test"');
  });
});
