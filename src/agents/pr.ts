import type { Config } from "../config.js";
import { GithubClient } from "../git/github.js";
import type { PrRef } from "../git/github.js";
import type { HttpOptions } from "../guardrails/http.js";
import { assertSafeBranch, branchName, pushBranch } from "../git/repo.js";
import type { StepContext, StepOutcome } from "../runner/types.js";
import { setJobFields } from "../state/queue.js";
import type { DatabaseSync } from "node:sqlite";
import type { Job } from "../state/types.js";

const MAX_TITLE_EXPLANATION = 72;
const FOOTER = "Opened by Moonlighter, the night shift. Nothing was merged.";

export interface PrDeps {
  db: DatabaseSync;
  cfg: Pick<Config, "target" | "dryRun" | "githubToken">;
  http?: HttpOptions;
  apiBase?: string;
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const location = (job: Job): string => (job.line === null ? job.file : `${job.file}:${job.line}`);

function checksOf(job: Job): string[] {
  const decide = job.results.decide;
  const checks = typeof decide === "object" && decide !== null ? (decide as { checks?: unknown }).checks : undefined;
  return Array.isArray(checks) ? checks.filter((c): c is string => typeof c === "string") : [];
}

function sessionOf(job: Job): string {
  const fix = job.results.fix;
  const id = typeof fix === "object" && fix !== null ? (fix as { tirionSession?: unknown }).tirionSession : undefined;
  return typeof id === "string" ? id : "unknown";
}

export function prTitle(job: Job): string {
  return `Moonlighter: ${clip((job.explanation ?? `fix ${job.rule}`).trim(), MAX_TITLE_EXPLANATION)}`;
}

export function prBody(job: Job, cfg: Pick<Config, "target">): string {
  const host = cfg.target.sonarHost.replace(/\/+$/, "");
  const link = `${host}/project/issues?id=${cfg.target.sonarProjectKey}&open=${job.issueKey}`;
  const checks = checksOf(job);
  return [
    "## Issue",
    `- Rule: \`${job.rule}\``,
    `- Location: \`${location(job)}\``,
    `- Message: ${job.message}`,
    `- [View in SonarQube](${link})`,
    "",
    "## Change",
    job.explanation ?? "(no explanation recorded)",
    "",
    "## Verification",
    ...(checks.length ? checks.map((c) => `- ${c}`) : ["- (no checks recorded)"]),
    "",
    `Tirion session: \`${sessionOf(job)}\``,
    "",
    FOOTER,
    "",
  ].join("\n");
}

async function openOrReuse(deps: PrDeps, github: GithubClient, job: Job, branch: string): Promise<{ pr: PrRef; reused: boolean }> {
  const { githubRepo, baseBranch } = deps.cfg.target;
  const existing = await github.findPr(githubRepo, branch);
  if (existing) return { pr: existing, reused: true };
  const pr = await github.createPr(githubRepo, { title: prTitle(job), head: branch, base: baseBranch, body: prBody(job, deps.cfg) });
  return { pr, reused: false };
}

async function publish(deps: PrDeps, job: Job, branch: string): Promise<StepOutcome> {
  const token = deps.cfg.githubToken;
  if (!token) throw new Error("GITHUB_TOKEN is required to open a pull request (set it in .env or the shell)");
  const { workDir, baseBranch } = deps.cfg.target;
  await pushBranch(workDir, branch, baseBranch, { token });
  const github = new GithubClient({ token, ...deps.http, ...(deps.apiBase ? { apiBase: deps.apiBase } : {}) });
  const { pr, reused } = await openOrReuse(deps, github, job, branch);
  setJobFields(deps.db, job.id, { prUrl: pr.url });
  return { kind: "advance", result: { prUrl: pr.url, number: pr.number, reused } };
}

export function openPrStep(deps: PrDeps): (ctx: StepContext) => Promise<StepOutcome> {
  return async ({ job, log }) => {
    const branch = job.branch ?? branchName(job);
    assertSafeBranch(branch, deps.cfg.target.baseBranch);
    if (!deps.cfg.dryRun) return publish(deps, job, branch);
    const title = prTitle(job);
    const body = prBody(job, deps.cfg);
    log.write({ agent: "fixer", jobId: job.id, step: "open_pr", outcome: "dry_run", durationMs: null, detail: { branch, title } });
    return { kind: "advance", result: { dryRun: true, branch, title, body } };
  };
}
