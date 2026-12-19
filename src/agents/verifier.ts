import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Config } from "../config.js";
import type { StepContext, StepOutcome } from "../runner/types.js";
import type { SonarClient } from "../sonar/client.js";
import { runScan, waitForTask } from "../sonar/scanner.js";
import type { ScanExec } from "../sonar/scanner.js";
import { newIssues, targetStillPresent, toRef } from "./issue-match.js";
import type { IssueRef } from "./issue-match.js";
import { decide } from "./verifier-rules.js";
import type { Evidence, FixEvidence, ScanEvidence, TestEvidence } from "./verifier-rules.js";

const run = promisify(execFile);
const TEST_TIMEOUT_MS = 15 * 60 * 1000;
const OUTPUT_TAIL_CHARS = 2000;
const TIMEOUT_EXIT_CODE = 124;
const MAX_STORED_NEW_ISSUES = 50;
const SECRET_ENV = ["SONAR_TOKEN", "GITHUB_TOKEN"];

export const verifyProjectKey = (cfg: Pick<Config, "target">): string => `${cfg.target.sonarProjectKey}-moonlighter-verify`;

type VerifierClient = Pick<SonarClient, "searchIssuesByKeys" | "searchOpenIssues" | "ceTask">;

export interface VerifierDeps {
  cfg: Pick<Config, "target" | "limits" | "sonarToken" | "sonarOrganization">;
  client: VerifierClient;
  exec?: ScanExec;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  testTimeoutMs?: number;
  scannerRoot?: string;
}

type Handler = (ctx: StepContext) => Promise<StepOutcome>;

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of SECRET_ENV) delete env[name];
  return env;
}

/** Runs the target's test command through /bin/sh; never throws on a failing command. */
export async function runTests(command: string, cwd: string, timeoutMs = TEST_TIMEOUT_MS): Promise<TestEvidence> {
  try {
    const { stdout, stderr } = await run("/bin/sh", ["-c", command], { cwd, env: cleanEnv(), timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return { passed: true, exitCode: 0, outputTail: `${stdout}${stderr}`.slice(-OUTPUT_TAIL_CHARS) };
  } catch (err) {
    const e = err as { code?: unknown; killed?: boolean; stdout?: unknown; stderr?: unknown; message?: string };
    const output = `${typeof e.stdout === "string" ? e.stdout : ""}${typeof e.stderr === "string" ? e.stderr : ""}`;
    const exitCode = typeof e.code === "number" ? e.code : TIMEOUT_EXIT_CODE;
    const text = e.killed ? `${output}\n[test command timed out]` : output || (e.message ?? "");
    return { passed: false, exitCode, outputTail: text.slice(-OUTPUT_TAIL_CHARS) };
  }
}

export function testStep(deps: VerifierDeps): Handler {
  return async () => ({
    kind: "advance",
    result: await runTests(deps.cfg.target.testCommand, resolve(deps.cfg.target.workDir), deps.testTimeoutMs),
  });
}

async function originalIssue(deps: VerifierDeps, ctx: StepContext): Promise<IssueRef> {
  const [found] = await deps.client.searchIssuesByKeys([ctx.job.issueKey]);
  return found ? toRef(found) : { rule: ctx.job.rule, path: ctx.job.file, message: ctx.job.message };
}

async function scanOnce(deps: VerifierDeps, ctx: StepContext): Promise<ScanEvidence & Record<string, unknown>> {
  const { target, sonarToken, sonarOrganization } = deps.cfg;
  const verifyKey = verifyProjectKey(deps.cfg);
  const original = await originalIssue(deps, ctx);
  const baseline = (await deps.client.searchOpenIssues(target.sonarProjectKey)).map(toRef);
  const { ceTaskId } = await runScan({
    workDir: resolve(target.workDir),
    projectKey: verifyKey,
    organization: sonarOrganization,
    token: sonarToken,
    workingDir: resolve(deps.scannerRoot ?? "state/scanner", String(ctx.job.id)),
    host: target.sonarHost,
    ...(deps.exec ? { exec: deps.exec } : {}),
  });
  await waitForTask(deps.client, ceTaskId, {
    intervalMs: deps.pollIntervalMs ?? 5000,
    timeoutMs: deps.pollTimeoutMs ?? 10 * 60 * 1000,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  const after = (await deps.client.searchOpenIssues(verifyKey)).map(toRef);
  const fresh = newIssues(after, baseline).map((i) => ({ rule: i.rule, path: i.path, line: i.line ?? null, message: i.message }));
  return {
    ceTaskId,
    rule: original.rule,
    path: original.path,
    targetStillPresent: targetStillPresent(original, baseline, after),
    newIssues: fresh.slice(0, MAX_STORED_NEW_ISSUES),
    afterCount: after.length,
    baselineCount: baseline.length,
  };
}

export function scanStep(deps: VerifierDeps): Handler {
  return async (ctx) => ({ kind: "advance", result: await scanOnce(deps, ctx) });
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function section<T>(results: Record<string, unknown>, step: string, ok: (r: Record<string, unknown>) => boolean): T {
  const value = results[step];
  if (!isRecord(value) || !ok(value)) throw new Error(`Cannot decide: the results of step "${step}" are missing or malformed`);
  return value as T;
}

export function readEvidence(results: Record<string, unknown>): Evidence {
  return {
    test: section<TestEvidence>(results, "test", (r) => typeof r.passed === "boolean" && typeof r.exitCode === "number"),
    scan: section<ScanEvidence>(results, "scan", (r) => typeof r.targetStillPresent === "boolean" && Array.isArray(r.newIssues)),
    fix: section<FixEvidence>(results, "fix", (r) => typeof r.linesChanged === "number"),
  };
}

export function decideStep(deps: Pick<VerifierDeps, "cfg">): Handler {
  return (ctx) => Promise.resolve(decide(readEvidence(ctx.job.results), deps.cfg.limits));
}
