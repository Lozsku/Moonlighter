import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Config } from "../config.js";
import type { Job } from "../state/types.js";

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;
const BRANCH_PREFIX = "moonlighter/";
const COMMITTER = ["-c", "user.name=Moonlighter", "-c", "user.email=moonlighter@users.noreply.github.com"];

/** Moonlighter's own virtualenv must never end up in a fix commit; it is excluded locally in .git/info/exclude. */
const VENV_EXCLUDE = ".venv/";

type TargetConfig = Pick<Config, "target">;

async function exec(file: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run(file, args, { ...(cwd ? { cwd } : {}), ...(env ? { env } : {}), maxBuffer: MAX_BUFFER });
  return stdout;
}

const git = (workDir: string, args: string[]): Promise<string> => exec("git", args, workDir);

/** Appends .venv/ to .git/info/exclude unless it is already listed. */
function excludeVenv(workDir: string): void {
  const infoDir = join(workDir, ".git", "info");
  const file = join(infoDir, "exclude");
  mkdirSync(infoDir, { recursive: true });
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split(/\r?\n/).some((l) => l.trim() === VENV_EXCLUDE || l.trim() === ".venv")) return;
  appendFileSync(file, `${current === "" || current.endsWith("\n") ? "" : "\n"}${VENV_EXCLUDE}\n`);
}

/** Clones the target repo into workDir (and runs setupCommand) unless a clone is already there. */
export async function ensureClone(cfg: TargetConfig, opts: { cloneUrl?: string } = {}): Promise<void> {
  const { workDir, githubRepo, setupCommand } = cfg.target;
  if (existsSync(join(workDir, ".git"))) {
    excludeVenv(workDir);
    return;
  }
  const url = opts.cloneUrl ?? `https://github.com/${githubRepo}.git`;
  await exec("git", ["clone", url, workDir]);
  excludeVenv(workDir);
  if (setupCommand.trim() !== "") await exec("/bin/sh", ["-c", setupCommand], workDir);
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

/** SonarQube keys share long prefixes, so the branch uses the first 10 hex characters of the key's sha256. */
const issueHash = (issueKey: string): string => createHash("sha256").update(issueKey).digest("hex").slice(0, 10);

export function branchName(job: Pick<Job, "rule" | "issueKey">): string {
  return `${BRANCH_PREFIX}${slug(job.rule.replaceAll(":", "-"))}-${issueHash(job.issueKey)}`;
}

export function assertSafeBranch(name: string, baseBranch: string): void {
  if (!name.startsWith(BRANCH_PREFIX) || name === baseBranch) {
    throw new Error(`Refusing to touch branch "${name}": only ${BRANCH_PREFIX}* branches other than ${baseBranch} are allowed`);
  }
}

/** Resets the fix branch to a fresh origin/<base>, discarding any half-made edit. */
export async function prepareBranch(workDir: string, branch: string, baseBranch: string): Promise<void> {
  assertSafeBranch(branch, baseBranch);
  await git(workDir, ["fetch", "origin", baseBranch]);
  await git(workDir, ["checkout", "-f", "-B", branch, `origin/${baseBranch}`]);
  await git(workDir, ["clean", "-fd"]);
}

export interface DiffStat {
  files: string[];
  linesChanged: number;
}

export async function diffStat(workDir: string, baseRef: string): Promise<DiffStat> {
  await git(workDir, ["add", "-A", "-N"]);
  const out = await git(workDir, ["diff", "--numstat", baseRef]);
  const files: string[] = [];
  let linesChanged = 0;
  for (const line of out.split("\n").filter((l) => l !== "")) {
    const [added = "0", deleted = "0", ...rest] = line.split("\t");
    files.push(rest.join("\t"));
    linesChanged += (Number(added) || 0) + (Number(deleted) || 0);
  }
  return { files, linesChanged };
}

/** Commits every change (including new files); returns the sha, or null when there is nothing to commit. */
export async function commitAll(workDir: string, message: string): Promise<string | null> {
  await git(workDir, ["add", "-A"]);
  if ((await git(workDir, ["diff", "--cached", "--name-only"])).trim() === "") return null;
  await git(workDir, [...COMMITTER, "commit", "-q", "-m", message]);
  return (await git(workDir, ["rev-parse", "HEAD"])).trim();
}

export async function diffText(workDir: string, baseRef: string, maxChars: number): Promise<string> {
  const text = await git(workDir, ["diff", baseRef]);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[diff truncated]` : text;
}

/** Git reads this config from the environment, so the token never appears in a process list or an error. */
function authEnv(token: string): NodeJS.ProcessEnv {
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.extraheader",
    GIT_CONFIG_VALUE_0: header,
  };
}

export async function pushBranch(workDir: string, branch: string, baseBranch: string, opts: { token?: string } = {}): Promise<void> {
  assertSafeBranch(branch, baseBranch);
  await exec("git", ["push", "--force-with-lease", "origin", branch], workDir, opts.token ? authEnv(opts.token) : undefined);
}
