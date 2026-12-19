import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunLog, readRunLog, startHeartbeat } from "../../src/log/runlog.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "runlog-"));
  file = join(dir, "nested", "run.jsonl");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const base = { agent: "scout", jobId: 1, step: "search" };
const lines = () =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "");

describe("RunLog.write", () => {
  it("appends one parseable line per call with injected ts and runId", () => {
    const log = new RunLog(file, "run-1", () => new Date("2026-01-02T03:04:05.000Z"));
    log.write({ ...base, outcome: "started", durationMs: null });
    log.write({ ...base, outcome: "ok", durationMs: 5, detail: { n: 1 } });
    const parsed = lines().map((l) => JSON.parse(l));
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ ts: "2026-01-02T03:04:05.000Z", runId: "run-1", outcome: "started" });
    expect(parsed[1].detail).toEqual({ n: 1 });
  });
});

describe("RunLog.time", () => {
  it("writes started then ok with durationMs", async () => {
    const log = new RunLog(file, "r");
    await expect(log.time(base, async () => 42)).resolves.toBe(42);
    const [a, b] = readRunLog(file);
    expect(a?.outcome).toBe("started");
    expect(b?.outcome).toBe("ok");
    expect(typeof b?.durationMs).toBe("number");
  });

  it("writes started then error with message and rethrows", async () => {
    const log = new RunLog(file, "r");
    await expect(
      log.time(base, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const [a, b] = readRunLog(file);
    expect(a?.outcome).toBe("started");
    expect(b).toMatchObject({ outcome: "error", detail: { message: "boom" } });
    expect(typeof b?.durationMs).toBe("number");
  });

  it("stringifies non-Error throws", async () => {
    const log = new RunLog(file, "r");
    await expect(log.time(base, () => Promise.reject("bad"))).rejects.toBe("bad");
    expect(readRunLog(file)[1]?.detail).toEqual({ message: "bad" });
  });
});

describe("readRunLog", () => {
  it("skips a truncated final line", () => {
    const log = new RunLog(file, "r");
    log.write({ ...base, outcome: "ok", durationMs: 1 });
    appendFileSync(file, '{"ts":"2026-01-01T00:00:0');
    expect(readRunLog(file)).toHaveLength(1);
  });

  it("skips non-object JSON lines", () => {
    const log = new RunLog(file, "r");
    log.write({ ...base, outcome: "ok", durationMs: 1 });
    appendFileSync(file, "42\n");
    expect(readRunLog(file)).toHaveLength(1);
  });

  it("keeps the first entry after a torn line readable on reopen", () => {
    new RunLog(file, "r").write({ ...base, outcome: "ok", durationMs: 1 });
    appendFileSync(file, '{"ts":"2026-01-01T00:00:0');
    new RunLog(file, "r2").write({ ...base, outcome: "resumed", durationMs: null });
    const entries = readRunLog(file);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.outcome).toBe("resumed");
  });

  it("does not add a newline for an empty or newline-terminated file", () => {
    new RunLog(file, "r").write({ ...base, outcome: "ok", durationMs: 1 });
    new RunLog(file, "r");
    expect(lines()).toHaveLength(1);
    expect(readFileSync(file, "utf8").endsWith("}\n")).toBe(true);
  });

  it("returns [] for a missing file", () => {
    expect(readRunLog(join(dir, "nope.jsonl"))).toEqual([]);
  });
});

describe("startHeartbeat", () => {
  it("writes a heartbeat and calls onBeat per interval, and stops", () => {
    vi.useFakeTimers();
    const onBeat = vi.fn();
    const stop = startHeartbeat({ log: new RunLog(file, "r"), intervalMs: 1000, onBeat });
    vi.advanceTimersByTime(3000);
    const entries = readRunLog(file);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ agent: "runner", step: "heartbeat", outcome: "heartbeat", jobId: null });
    expect(Object.keys(entries[0]?.detail ?? {})).toEqual(["uptimeS", "rssMb"]);
    expect(onBeat).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(5000);
    expect(readRunLog(file)).toHaveLength(3);
  });

  it("keeps beating when onBeat throws", () => {
    vi.useFakeTimers();
    const onBeat = vi.fn(() => {
      throw new Error("db down");
    });
    const stop = startHeartbeat({ log: new RunLog(file, "r"), intervalMs: 1000, onBeat });
    vi.advanceTimersByTime(3000);
    stop();
    expect(onBeat).toHaveBeenCalledTimes(3);
    expect(readRunLog(file)).toHaveLength(3);
  });

  it("works without onBeat and does not crash when the log write fails", () => {
    vi.useFakeTimers();
    const log = new RunLog(file, "r");
    vi.spyOn(log, "write").mockImplementation(() => {
      throw new Error("disk full");
    });
    const stop = startHeartbeat({ log, intervalMs: 1000 });
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
    stop();
  });
});

describe("crash durability", () => {
  it("leaves only whole lines after SIGKILL (uses the real RunLog from source)", async () => {
    const src = pathToFileURL(join(process.cwd(), "src/log/runlog.ts")).href;
    const script = `
      import { RunLog } from ${JSON.stringify(src)};
      const log = new RunLog(${JSON.stringify(file)}, "crash");
      for (let i = 0; ; i++) {
        log.write({ agent: "runner", jobId: i, step: "loop", outcome: "ok", durationMs: null, detail: { pad: "x".repeat(2000) } });
        if (i === 0) process.stdout.write("first\\n");
      }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(new Error("child exited early")));
      child.stdout.once("data", () => resolve());
    });
    await new Promise((r) => setTimeout(r, 50));
    const exited = new Promise((r) => child.once("exit", (_c, sig) => r(sig)));
    child.kill("SIGKILL");
    expect(await exited).toBe("SIGKILL");

    const raw = readFileSync(file, "utf8").split("\n");
    const entries = readRunLog(file);
    expect(entries.length).toBeGreaterThan(0);
    // Every newline-terminated line parses; at most the last fragment may be torn.
    const complete = raw.slice(0, -1);
    expect(complete.every((l) => JSON.parse(l).runId === "crash")).toBe(true);
    expect(entries).toHaveLength(complete.length);

    new RunLog(file, "crash").write({ agent: "runner", jobId: null, step: "resume", outcome: "resumed", durationMs: null });
    expect(readRunLog(file).at(-1)?.outcome).toBe("resumed");
  }, 20000);
});
