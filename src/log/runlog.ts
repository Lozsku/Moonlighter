import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export type LogEntry = {
  ts: string;
  runId: string;
  agent: string;
  jobId: number | null;
  step: string;
  outcome: string;
  durationMs: number | null;
  detail?: Record<string, unknown>;
};

type Clock = () => Date;
type TimeBase = Pick<LogEntry, "agent" | "jobId" | "step">;

export class RunLog {
  private readonly filePath: string;
  private readonly runId: string;
  private readonly now: Clock;

  constructor(filePath: string, runId: string, now: Clock = () => new Date()) {
    this.filePath = filePath;
    this.runId = runId;
    this.now = now;
    mkdirSync(dirname(filePath), { recursive: true });
    this.terminateTornLine();
  }

  /** If a crash left a final line without a newline, end it so later entries stay intact. */
  private terminateTornLine(): void {
    if (!existsSync(this.filePath)) return;
    const fd = openSync(this.filePath, "a+");
    try {
      const size = fstatSync(fd).size;
      if (size === 0) return;
      const last = Buffer.alloc(1);
      readSync(fd, last, 0, 1, size - 1);
      if (last[0] === 0x0a) return;
      writeSync(fd, "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /** Appends one JSON line and fsyncs it before returning. */
  write(entry: Omit<LogEntry, "ts" | "runId">): LogEntry {
    const full: LogEntry = { ts: this.now().toISOString(), runId: this.runId, ...entry };
    const fd = openSync(this.filePath, "a");
    try {
      writeSync(fd, `${JSON.stringify(full)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return full;
  }

  async time<T>(base: TimeBase, fn: () => Promise<T>): Promise<T> {
    const began = performance.now();
    const elapsed = (): number => Math.round(performance.now() - began);
    this.write({ ...base, outcome: "started", durationMs: null });
    try {
      const result = await fn();
      this.write({ ...base, outcome: "ok", durationMs: elapsed() });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.write({ ...base, outcome: "error", durationMs: elapsed(), detail: { message } });
      throw err;
    }
  }
}

function parseLine(line: string): LogEntry | null {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" ? (value as LogEntry) : null;
  } catch {
    return null;
  }
}

/** Reads all complete entries, skipping unparsable lines (e.g. a torn last line). */
export function readRunLog(filePath: string): LogEntry[] {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(parseLine)
    .filter((entry): entry is LogEntry => entry !== null);
}

export function startHeartbeat(opts: { log: RunLog; intervalMs: number; onBeat?: () => void }): () => void {
  const beat = (): void => {
    try {
      opts.log.write({
        agent: "runner",
        jobId: null,
        step: "heartbeat",
        outcome: "heartbeat",
        durationMs: null,
        detail: { uptimeS: Math.round(process.uptime()), rssMb: Math.round(process.memoryUsage().rss / 1048576) },
      });
      opts.onBeat?.();
    } catch {
      // A failed beat must never crash the run.
    }
  };
  const timer = setInterval(beat, opts.intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
