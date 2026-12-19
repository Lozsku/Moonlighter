import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { readRunLog } from "../../src/log/runlog.js";
import { runQueue } from "../../src/runner/job-runner.js";
import { bootSession, endSession } from "../../src/runner/session.js";
import { enqueue, listJobs } from "../../src/state/queue.js";
import { getRun } from "../../src/state/runs.js";
import { JOB_STEPS } from "../../src/state/types.js";
import { newJob, useTempDb } from "../state/helpers.js";
import { appendDurable, makeHandlers } from "./helpers.js";

const ctx = useTempDb();

/** Node 22 type stripping does not map ".js" imports to ".ts", so the child adds a resolve hook. */
function childScript(p: { counts: string; marker: string; logDir: string }): string {
  const url = (rel: string) => JSON.stringify(pathToFileURL(join(process.cwd(), rel)).href);
  return `
    import { registerHooks } from "node:module";
    import { appendFileSync, fsyncSync, openSync, closeSync, writeFileSync } from "node:fs";
    registerHooks({ resolve(spec, c, next) {
      try { return next(spec, c); } catch (e) { if (spec.endsWith(".js")) return next(spec.slice(0, -3) + ".ts", c); throw e; }
    } });
    const { bootSession } = await import(${url("src/runner/session.ts")});
    const { runQueue } = await import(${url("src/runner/job-runner.ts")});
    const add = (l) => { const fd = openSync(${JSON.stringify(p.counts)}, "a"); appendFileSync(fd, l + "\\n"); fsyncSync(fd); closeSync(fd); };
    const handlers = {};
    for (const step of ["fix", "test", "scan", "decide", "open_pr"]) {
      handlers[step] = async (ctx) => {
        add(ctx.job.issueKey + ":" + step);
        if (step === "scan" && ctx.job.issueKey === "k2") {
          writeFileSync(${JSON.stringify(p.marker)}, "x");
          setInterval(() => {}, 1000);
          await new Promise(() => {});
        }
        return { kind: "advance", result: step };
      };
    }
    const s = bootSession({ dbPath: ${JSON.stringify(ctx.path)}, logDir: ${JSON.stringify(p.logDir)} });
    await runQueue(s.db, s.log, handlers, { maxAttemptsPerIssue: 2 });
  `;
}

async function waitFor(file: string, child: ReturnType<typeof spawn>): Promise<void> {
  const deadline = Date.now() + 30000;
  while (!existsSync(file)) {
    if (child.exitCode !== null) throw new Error(`child exited early (${child.exitCode})`);
    if (Date.now() > deadline) throw new Error("marker never appeared");
    await new Promise((r) => setTimeout(r, 25));
  }
}

it("resumes after a real SIGKILL without redoing finished work", async () => {
  const counts = join(ctx.dir, "counts.txt");
  const marker = join(ctx.dir, "marker");
  const logDir = join(ctx.dir, "logs");
  const seed = bootSession({ dbPath: ctx.path, logDir, now: () => new Date("2026-01-01T00:00:00Z") });
  for (const [i, key] of ["k1", "k2", "k3"].entries()) enqueue(seed.db, seed.run.id, newJob(key, 3 - i));
  endSession(seed, "finished", null);
  seed.db.close();

  const child = spawn(process.execPath, ["--input-type=module", "-e", childScript({ counts, marker, logDir })], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  await waitFor(marker, child);
  const exited = new Promise((r) => child.once("exit", (_c, sig) => r(sig)));
  child.kill("SIGKILL");
  expect(await exited).toBe("SIGKILL");

  const session = bootSession({ dbPath: ctx.path, logDir });
  const handlers = makeHandlers(
    Object.fromEntries(
      JOB_STEPS.map((step) => [
        step,
        async (c: { job: { issueKey: string } }) => {
          appendDurable(counts, `${c.job.issueKey}:${step}`);
          return { kind: "advance" as const, result: step };
        },
      ]),
    ),
  );
  await runQueue(session.db, session.log, handlers, { maxAttemptsPerIssue: 2 });

  expect(listJobs(session.db).map((j) => j.status)).toEqual(["done", "done", "done"]);
  expect(session.resumed).toBe(true);
  expect(getRun(session.db, session.run.id)?.restarts).toBe(1);

  const lines = readFileSync(counts, "utf8").split("\n").filter(Boolean);
  const count = (l: string) => lines.filter((x) => x === l).length;
  for (const step of JOB_STEPS) expect(count(`k1:${step}`)).toBe(1);
  expect(count("k2:fix")).toBe(1);
  expect(count("k2:test")).toBe(1);
  expect(count("k2:scan")).toBe(2);

  const log = readRunLog(join(logDir, `${session.run.id}.jsonl`));
  expect(log.some((e) => e.jobId === null && e.step === "run" && e.outcome === "resumed")).toBe(true);
  const jobResumed = log.find((e) => e.jobId !== null && e.outcome === "resumed");
  expect(jobResumed?.detail).toMatchObject({ interruptedStep: "scan" });
  session.db.close();
}, 90000);
