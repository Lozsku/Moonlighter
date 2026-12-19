import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TransientError } from "../../src/guardrails/retry.js";
import { runScan, scannerArgs, waitForTask } from "../../src/sonar/scanner.js";
import type { ScanExec } from "../../src/sonar/scanner.js";
import type { CeTask } from "../../src/sonar/types.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "moonlighter-scan-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const opts = (exec: ScanExec) => ({ workDir: dir, projectKey: "p-moonlighter-verify", organization: "org", token: "SECRET-TOKEN", workingDir: join(dir, "w"), exec });

describe("runScan", () => {
  it("reads ceTaskId, passes the token only via env, and ignores a failing exit code", async () => {
    const seen: { file?: string; args?: string[]; cwd?: string; token?: string } = {};
    const exec: ScanExec = async (file, args, o) => {
      Object.assign(seen, { file, args, cwd: o.cwd, token: o.env.SONAR_TOKEN });
      writeFileSync(join(dir, "w", "report-task.txt"), "projectKey=p\nceTaskId=AX-1\n");
      return { exitCode: 1, stderr: "QUALITY GATE STATUS: FAILED" };
    };
    expect(await runScan(opts(exec))).toEqual({ ceTaskId: "AX-1" });
    expect(seen.file).toBe("npx");
    expect(seen.cwd).toBe(dir);
    expect(seen.token).toBe("SECRET-TOKEN");
    expect(seen.args?.join(" ")).not.toContain("SECRET-TOKEN");
    expect(seen.args).toEqual([
      "--yes", "@sonar/scan@5.1.0", "-Dsonar.organization=org", "-Dsonar.projectKey=p-moonlighter-verify",
      "-Dsonar.scm.disabled=true", `-Dsonar.working.directory=${join(dir, "w")}`,
    ]);
    expect(seen.args?.some((a) => a.includes("qualitygate"))).toBe(false);
  });

  it("throws TransientError without a report on a non-zero exit, with a redacted 500-char tail", async () => {
    const exec: ScanExec = async () => ({ exitCode: 3, stderr: `${"x".repeat(900)} SECRET-TOKEN end` });
    const err = await runScan(opts(exec)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransientError);
    expect((err as Error).message).not.toContain("SECRET-TOKEN");
    expect((err as Error).message.length).toBeLessThan(600);
    expect((err as Error).message).toContain("end");
  });

  it("does not trust a stale report and fails when a clean exit wrote none", async () => {
    mkdtempSync(join(dir, "x"));
    await runScan({ ...opts(async () => ({ exitCode: 0, stderr: "" })), workingDir: join(dir, "w") }).then(
      () => expect.unreachable(),
      (e: unknown) => expect((e as Error).message).toContain("no ceTaskId"),
    );
  });

  it("adds sonar.host.url only for a non-default host", () => {
    const base = { projectKey: "p", organization: "o", workingDir: "/w" };
    expect(scannerArgs({ ...base, host: "https://sonarcloud.io/" }).some((a) => a.includes("host.url"))).toBe(false);
    expect(scannerArgs({ ...base, host: "https://sonarqube.us" })).toContain("-Dsonar.host.url=https://sonarqube.us");
  });
});

describe("waitForTask", () => {
  const client = (statuses: string[]) => {
    const calls: string[] = [];
    return { calls, ceTask: async (id: string): Promise<CeTask> => { calls.push(id); return { status: statuses.shift() ?? "PENDING", analysisId: "an-1", errorMessage: "bad" }; } };
  };
  const fakeTime = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => { t += ms; } };
  };

  it("polls through PENDING and IN_PROGRESS until SUCCESS", async () => {
    const c = client(["PENDING", "IN_PROGRESS", "SUCCESS"]);
    const task = await waitForTask(c, "id1", { intervalMs: 5000, timeoutMs: 60000, ...fakeTime() });
    expect(task.analysisId).toBe("an-1");
    expect(c.calls).toEqual(["id1", "id1", "id1"]);
  });

  it.each(["FAILED", "CANCELED"])("throws on %s", async (status) => {
    await expect(waitForTask(client([status]), "id1", { intervalMs: 1, timeoutMs: 10, ...fakeTime() })).rejects.toThrow(`${status}: bad`);
  });

  it("times out", async () => {
    await expect(waitForTask(client([]), "id1", { intervalMs: 5000, timeoutMs: 20000, ...fakeTime() })).rejects.toThrow(/still PENDING after 20000 ms/);
  });
});
