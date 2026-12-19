import { describe, expect, it } from "vitest";
import { formatScoutReport } from "../../src/cli-scout.js";
import type { Job } from "../../src/state/types.js";

const job = (over: Partial<Job>): Job => ({
  id: 1, runId: "r", issueKey: "k", rule: "ts:S1", file: "a.ts", line: 3, severity: "HIGH", effort: 5, rank: 295,
  message: "msg", status: "queued", step: "fix", stepStartedAt: null, attempts: 0, results: {}, branch: null,
  prUrl: null, explanation: null, lastReason: null, createdAt: "", updatedAt: "", ...over,
});

describe("formatScoutReport", () => {
  it("lists queued by rank and skipped with reasons", () => {
    const out = formatScoutReport(
      { found: 3, enqueued: 2, skipped: 1, hotspots: 0, gate: "OK" },
      [job({ id: 1, rank: 100 }), job({ id: 2, rank: 300, line: null, message: "x".repeat(100) }), job({ status: "skipped", lastReason: "why", step: null })],
    );
    const lines = out.split("\n");
    expect(lines[0]).toContain("gate OK");
    expect(lines.findIndex((l) => l.includes("300"))).toBeLessThan(lines.findIndex((l) => l.includes("100 ")));
    expect(out).toContain("a.ts  xxx");
    expect(out).toContain("…");
    expect(out).toContain("-> why");
  });

  it("shows (none) placeholders", () => {
    const out = formatScoutReport({ found: 0, enqueued: 0, skipped: 0, hotspots: 0, gate: "NONE" }, []);
    expect(out.match(/\(none\)/g)).toHaveLength(2);
  });
});
