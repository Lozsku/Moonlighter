import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { TransientError } from "../guardrails/retry.js";
import type { CeTask } from "./types.js";

const run = promisify(execFile);
const SCANNER_PACKAGE = "@sonar/scan@5.1.0";
const SCAN_TIMEOUT_MS = 20 * 60 * 1000;
const STDERR_TAIL_CHARS = 500;
const DEFAULT_HOST = "https://sonarcloud.io";

export type ScanExec = (
  file: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
) => Promise<{ exitCode: number; stderr: string }>;

const defaultExec: ScanExec = async (file, args, opts) => {
  try {
    const { stderr } = await run(file, args, { ...opts, maxBuffer: 64 * 1024 * 1024, timeout: SCAN_TIMEOUT_MS });
    return { exitCode: 0, stderr };
  } catch (err) {
    const e = err as { code?: unknown; stderr?: unknown; message?: string };
    const stderr = typeof e.stderr === "string" && e.stderr !== "" ? e.stderr : (e.message ?? "");
    return { exitCode: typeof e.code === "number" ? e.code : 1, stderr };
  }
};

export interface ScanOptions {
  workDir: string;
  projectKey: string;
  organization: string;
  token: string;
  /** Absolute directory outside the clone; the scanner writes report-task.txt here. */
  workingDir: string;
  host?: string;
  exec?: ScanExec;
}

export function scannerArgs(o: Pick<ScanOptions, "projectKey" | "organization" | "workingDir" | "host">): string[] {
  const args = [
    "--yes",
    SCANNER_PACKAGE,
    `-Dsonar.organization=${o.organization}`,
    `-Dsonar.projectKey=${o.projectKey}`,
    "-Dsonar.scm.disabled=true",
    `-Dsonar.working.directory=${o.workingDir}`,
  ];
  if (o.host && o.host.replace(/\/+$/, "") !== DEFAULT_HOST) args.push(`-Dsonar.host.url=${o.host}`);
  return args;
}

function readCeTaskId(reportPath: string): string | null {
  if (!existsSync(reportPath)) return null;
  const match = /^ceTaskId=(.+)$/m.exec(readFileSync(reportPath, "utf8"));
  return match ? (match[1] as string).trim() : null;
}

/**
 * Runs the scanner and returns the compute-engine task id. The scanner's exit code is not a
 * verdict (a fresh scratch project reports a failed gate), so only a missing report is an error.
 */
export async function runScan(opts: ScanOptions): Promise<{ ceTaskId: string }> {
  const reportPath = join(opts.workingDir, "report-task.txt");
  mkdirSync(opts.workingDir, { recursive: true });
  rmSync(reportPath, { force: true });
  const env = { ...process.env, SONAR_TOKEN: opts.token };
  const result = await (opts.exec ?? defaultExec)("npx", scannerArgs(opts), { cwd: opts.workDir, env });
  const ceTaskId = readCeTaskId(reportPath);
  if (ceTaskId) return { ceTaskId };
  const tail = result.stderr.replaceAll(opts.token, "***").slice(-STDERR_TAIL_CHARS);
  if (result.exitCode !== 0) throw new TransientError(`Sonar scanner exited ${result.exitCode} without a report: ${tail}`);
  throw new Error("Sonar scanner finished but wrote no ceTaskId to report-task.txt");
}

export interface WaitOptions {
  intervalMs: number;
  timeoutMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls the compute-engine task until SUCCESS. FAILED or CANCELED throws; anything else is still running. */
export async function waitForTask(client: { ceTask(id: string): Promise<CeTask> }, id: string, opts: WaitOptions): Promise<CeTask> {
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const task = await client.ceTask(id);
    if (task.status === "SUCCESS") return task;
    if (task.status === "FAILED" || task.status === "CANCELED") {
      throw new Error(`Sonar analysis task ${id} ${task.status}${task.errorMessage ? `: ${task.errorMessage}` : ""}`);
    }
    if (now() >= deadline) throw new Error(`Sonar analysis task ${id} still ${task.status} after ${opts.timeoutMs} ms`);
    await sleep(opts.intervalMs);
  }
}
