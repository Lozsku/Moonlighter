import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scriptedModel } from "@future-agi/omega-core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFixTask, fixStep, parseTirionOutput, runTirion } from "../../src/agents/fixer.js";
import { TransientError } from "../../src/guardrails/retry.js";
import { branchName } from "../../src/git/repo.js";
import { enqueue, getJob } from "../../src/state/queue.js";
import { getRun, startOrResumeRun } from "../../src/state/runs.js";
import { useTempDb, newJob } from "../state/helpers.js";
import { git, useOrigin } from "../git/helpers.js";
import type { StepContext } from "../../src/runner/types.js";

const FAKE = resolve("test/fixtures/fake-tirion.mjs");
const rule = { key: "python:S1128", name: "Unused imports", description: "Remove unused imports." };
const tirionCfg = { command: FAKE, timeoutSeconds: 30 };

describe("buildFixTask", () => {
  const job = { rule: "python:S1128", file: "a.py", line: 1, message: "Remove this unused import" } as never;
  it("includes the issue, the .env prohibition and the last reason", () => {
    const text = buildFixTask(job, { ...rule, description: "x".repeat(5000) }, "tests failed");
    expect(text).toContain("python:S1128 (Unused imports)");
    expect(text).toContain("a.py:1");
    expect(text).toContain("Do not read or list any .env or .env.example file.");
    expect(text).toContain("A previous attempt was rejected because: tests failed. Avoid that.");
    expect(text.length).toBeLessThan(4000);
    expect(buildFixTask(job, rule, null)).not.toContain("previous attempt");
  });
});

describe("parseTirionOutput", () => {
  it("tolerates surrounding text and rejects garbage", () => {
    expect(parseTirionOutput('hi\n{"a":1}\nbye')).toEqual({ a: 1 });
    expect(parseTirionOutput("nothing")).toBeNull();
    expect(parseTirionOutput("[1]")).toBeNull();
  });
});

describe("runTirion (fake tirion)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "moonlighter-tirion-"));
  });
  afterEach(() => {
    delete process.env.FAKE_SECRET;
    delete process.env.FAKE_SEEN_FILE;
    rmSync(dir, { recursive: true, force: true });
  });

  it("parses the result and keeps parent env out of the child", async () => {
    process.env.FAKE_SECRET = "xyz";
    const seen = join(dir, "seen.json");
    const res = await runTirion({ task: "File: none.txt", workDir: dir, cfg: { tirion: tirionCfg }, env: { FAKE_SEEN_FILE: seen } });
    expect(res).toMatchObject({ ok: true, sessionId: "sess-1", tokens: 150, estimatedUsd: 0.0025, error: null });
    const child = JSON.parse(readFileSync(seen, "utf8")) as { secret: string; args: string[]; task: string };
    expect(child.secret).toBe("absent");
    expect(child.args).toContain("result-json");
    expect(child.task).toContain("File: none.txt");
  });

  it("passes USER and LOGNAME but not other parent variables", async () => {
    process.env.FAKE_SECRET = "xyz";
    const prev = { USER: process.env.USER, LOGNAME: process.env.LOGNAME };
    process.env.USER = "alice";
    process.env.LOGNAME = "alice-l";
    try {
      const seen = join(dir, "seen.json");
      await runTirion({ task: "File: none.txt", workDir: dir, cfg: { tirion: tirionCfg }, env: { FAKE_SEEN_FILE: seen } });
      const child = JSON.parse(readFileSync(seen, "utf8")) as { secret: string; user: string; logname: string };
      expect(child).toMatchObject({ user: "alice", logname: "alice-l", secret: "absent" });
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("throws TransientError on exit 75", async () => {
    await expect(runTirion({ task: "t", workDir: dir, cfg: { tirion: tirionCfg }, env: { FAKE_MODE: "exit75" } })).rejects.toBeInstanceOf(TransientError);
  });

  it("returns ok:false on a failed outcome and when no JSON is printed", async () => {
    const res = await runTirion({ task: "t", workDir: dir, cfg: { tirion: tirionCfg }, env: { FAKE_MODE: "fail" } });
    expect(res).toMatchObject({ ok: false, error: "provider exploded", exitCode: 1 });
    const bad = await runTirion({ task: "t", workDir: dir, cfg: { tirion: { command: "true", timeoutSeconds: 5 } } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("no result JSON");
  });
});

describe("fixStep", () => {
  const ctx = useTempDb();
  const o = useOrigin();
  const setup = (turns: Parameters<typeof scriptedModel>[0]["turns"], mode = "ok") => {
    const { run } = startOrResumeRun(ctx.db);
    const job = enqueue(ctx.db, run.id, newJob("AZ123456789", 1, { rule: "python:S1128", file: "a.py", line: 1 }));
    const model = scriptedModel({ honorsMaxOutputTokens: true, hardBudget: { estimateInputTokens: () => 1000 }, turns });
    const step = fixStep({
      db: ctx.db,
      cfg: {
        target: { workDir: o.workDir, githubRepo: "x/y", baseBranch: "main", setupCommand: "" } as never,
        tirion: tirionCfg,
        model: { id: model.id },
        limits: { maxTokensPerAgentCall: 5000 } as never,
      },
      client: { showRule: () => Promise.resolve(rule) },
      cloneUrl: o.bare,
      providers: [model],
      tirionEnv: { FAKE_MODE: mode },
    });
    const stepCtx = (): StepContext => ({ job, attempt: 0, lastReason: null, log: undefined as never });
    return { job, run, step: () => step(stepCtx()) };
  };

  it("advances with a commit, saves the explanation and adds usage; rerun is safe", async () => {
    const t = setup(["Removed the unused os import.", "Removed the unused os import."]);
    const out = await t.step();
    expect(out.kind).toBe("advance");
    const result = (out as { result: Record<string, unknown> }).result;
    expect(result).toMatchObject({ branch: branchName(t.job), files: ["a.py"], linesChanged: 1, tirionSession: "sess-1", tirionTokens: 150, explanationSource: "model" });
    const saved = getJob(ctx.db, t.job.id);
    expect(saved?.branch).toBe(branchName(t.job));
    expect(saved?.explanation).toBe("Removed the unused os import.");
    expect(getRun(ctx.db, t.run.id)?.tokens).toBeGreaterThanOrEqual(150);
    const again = await t.step();
    expect((again as { result: Record<string, unknown> }).result.branch).toBe(result.branch);
    expect(git(o.workDir, "rev-list", "--count", "origin/main..HEAD").trim()).toBe("1");
  });

  it("finishes needs_human when Tirion changes nothing", async () => {
    const out = await setup(["unused"], "nochange").step();
    expect(out).toMatchObject({ kind: "finish", status: "needs_human" });
    expect((out as { reason: string }).reason).toContain("Tirion made no change: nothing to do");
  });

  it("throws (job fails) when Tirion errors and changes nothing, still recording usage", async () => {
    const t = setup(["unused"], "fail");
    await expect(t.step()).rejects.toThrow("Tirion failed: provider exploded");
    expect(getRun(ctx.db, t.run.id)?.tokens).toBe(150);
  });

  it("falls back to a deterministic explanation when the model fails", async () => {
    const t = setup([new Error("no key")]);
    const out = await t.step();
    expect((out as { result: Record<string, unknown> }).result.explanationSource).toBe("fallback");
    expect(getJob(ctx.db, t.job.id)?.explanation).toBe("Fixed Unused imports (python:S1128) in a.py:1.");
    writeFileSync(join(o.workDir, "x"), "");
  });
});
