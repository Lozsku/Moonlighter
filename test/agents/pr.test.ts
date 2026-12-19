import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openPrStep, prBody, prTitle } from "../../src/agents/pr.js";
import { assertSafeBranch, branchName, commitAll, ensureClone, prepareBranch, pushBranch } from "../../src/git/repo.js";
import { completeStep, beginStep, enqueue, getJob, setJobFields } from "../../src/state/queue.js";
import { startOrResumeRun } from "../../src/state/runs.js";
import type { StepContext } from "../../src/runner/types.js";
import { git, useOrigin } from "../git/helpers.js";
import { newJob, useTempDb } from "../state/helpers.js";

const target = { githubRepo: "own/repo", baseBranch: "main", sonarProjectKey: "Proj", sonarHost: "https://sonarcloud.io" };
const logged: { outcome: string }[] = [];
const log = { write: (e: { outcome: string }) => void logged.push(e) };

describe("open_pr", () => {
  const ctx = useTempDb();
  const o = useOrigin();

  async function setup(dryRun: boolean, explanation = "Removed the unused os import.") {
    const { run } = startOrResumeRun(ctx.db);
    let job = enqueue(ctx.db, run.id, newJob("AZ123456789", 1, { rule: "python:S1128", file: "a.py", line: 1, message: "Remove this import" }));
    const branch = branchName(job);
    await ensureClone({ target: { ...target, workDir: o.workDir, setupCommand: "" } } as never, { cloneUrl: o.bare });
    await prepareBranch(o.workDir, branch, "main");
    writeFileSync(join(o.workDir, "a.py"), "print(1)\n");
    await commitAll(o.workDir, "fix");
    setJobFields(ctx.db, job.id, { branch, explanation });
    beginStep(ctx.db, job.id, "fix");
    completeStep(ctx.db, job.id, "fix", { tirionSession: "sess-9" });
    for (const step of ["test", "scan"] as const) { beginStep(ctx.db, job.id, step); completeStep(ctx.db, job.id, step, {}); }
    beginStep(ctx.db, job.id, "decide");
    completeStep(ctx.db, job.id, "decide", { verdict: "accepted", checks: ["tests passed", "0 new issues"] });
    job = beginStep(ctx.db, job.id, "open_pr");
    const calls: { url: URL; init: RequestInit | undefined }[] = [];
    const respond = { existing: [] as unknown[] };
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (init?.method === "POST") return new Response(JSON.stringify({ html_url: "https://github.com/own/repo/pull/7", number: 7 }), { status: 201 });
      return new Response(JSON.stringify(respond.existing));
    }) as typeof fetch;
    const cfg = { target: { ...target, workDir: o.workDir }, dryRun, githubToken: "GH-SECRET" } as never;
    const step = openPrStep({ db: ctx.db, cfg, http: { fetch: fetchFn, retry: { sleep: async () => {} } } });
    const run1 = () => step({ job: getJob(ctx.db, job.id)!, attempt: 0, lastReason: null, log } as unknown as StepContext);
    return { job, branch, calls, respond, run1 };
  }

  it("dry run makes no API call and pushes nothing", async () => {
    const t = await setup(true);
    const out = await t.run1();
    expect(out).toMatchObject({ kind: "advance", result: { dryRun: true, branch: t.branch, title: "Moonlighter: Removed the unused os import." } });
    expect(t.calls).toHaveLength(0);
    expect(git(o.bare, "branch", "--list").includes("moonlighter")).toBe(false);
    expect(logged.at(-1)?.outcome).toBe("dry_run");
  });

  it("reuses an existing PR without a POST", async () => {
    const t = await setup(false);
    t.respond.existing = [{ html_url: "https://github.com/own/repo/pull/3", number: 3 }];
    const out = await t.run1();
    expect(out).toEqual({ kind: "advance", result: { prUrl: "https://github.com/own/repo/pull/3", number: 3, reused: true } });
    expect(t.calls.map((c) => c.init?.method)).toEqual(["GET"]);
    expect(t.calls[0]?.url.searchParams.get("head")).toBe(`own:${t.branch}`);
    expect(t.calls[0]?.url.searchParams.get("state")).toBe("all");
    expect(getJob(ctx.db, t.job.id)?.prUrl).toBe("https://github.com/own/repo/pull/3");
    expect(git(o.bare, "rev-parse", "--verify", t.branch).trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it("creates the PR with the exact JSON body and auth headers", async () => {
    const t = await setup(false);
    const out = await t.run1();
    expect(out).toEqual({ kind: "advance", result: { prUrl: "https://github.com/own/repo/pull/7", number: 7, reused: false } });
    const post = t.calls[1]!;
    expect(post.url.pathname).toBe("/repos/own/repo/pulls");
    const sent = JSON.parse(String(post.init?.body)) as Record<string, unknown>;
    expect(sent).toEqual({ title: "Moonlighter: Removed the unused os import.", head: t.branch, base: "main", body: prBody(getJob(ctx.db, t.job.id)!, { target } as never), draft: false });
    const headers = post.init?.headers as Record<string, string>;
    expect(headers).toMatchObject({ Authorization: "Bearer GH-SECRET", Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" });
    expect(getJob(ctx.db, t.job.id)?.prUrl).toBe("https://github.com/own/repo/pull/7");
  });

  it("requires GITHUB_TOKEN", async () => {
    const t = await setup(false);
    const step = openPrStep({ db: ctx.db, cfg: { target: { ...target, workDir: o.workDir }, dryRun: false } as never });
    await expect(step({ job: t.job, attempt: 0, lastReason: null, log } as unknown as StepContext)).rejects.toThrow("GITHUB_TOKEN");
  });

  it("can never push or target the base branch", async () => {
    const t = await setup(false);
    await expect(pushBranch(o.workDir, "main", "main")).rejects.toThrow("Refusing");
    expect(() => assertSafeBranch("main", "main")).toThrow();
    setJobFields(ctx.db, t.job.id, { branch: "main" });
    await expect(t.run1()).rejects.toThrow("Refusing");
    expect(t.calls).toHaveLength(0);
  });
});

describe("pr text", () => {
  it("clips the title to 72 characters of explanation and builds the body", () => {
    const job = { explanation: "x".repeat(100), rule: "r:S1", file: "a.py", line: 4, message: "msg", issueKey: "KEY1", results: { decide: { checks: ["c1"] }, fix: { tirionSession: "s1" } } } as never;
    expect(prTitle(job)).toHaveLength("Moonlighter: ".length + 72);
    const body = prBody(job, { target } as never);
    expect(body).toContain("https://sonarcloud.io/project/issues?id=Proj&open=KEY1");
    expect(body).toContain("- c1");
    expect(body).toContain("`s1`");
    expect(body).toContain("Opened by Moonlighter, the night shift. Nothing was merged.");
  });
});
