import { describe, expect, it } from "vitest";
import { decide } from "../../src/agents/verifier-rules.js";
import type { Evidence } from "../../src/agents/verifier-rules.js";

const limits = { maxDiffLines: 60 };
const good = (): Evidence => ({
  test: { passed: true, exitCode: 0, outputTail: "ok" },
  scan: { rule: "python:S1128", path: "a.py", targetStillPresent: false, newIssues: [] },
  fix: { linesChanged: 3 },
});
const issue = (n: number) => ({ rule: `r${n}`, path: `f${n}.py`, line: n, message: "m" });

describe("decide", () => {
  it("accepts with human-readable checks", () => {
    expect(decide(good(), limits)).toEqual({
      kind: "advance",
      result: { verdict: "accepted", checks: ["tests passed", "SonarQube no longer reports python:S1128", "0 new issues", "diff: 3 lines"] },
    });
  });

  it("rejects failing tests with the last output line", () => {
    const e = good();
    e.test = { passed: false, exitCode: 2, outputTail: "FAILED a\nassert 1 == 2\n\n" };
    expect(decide(e, limits)).toEqual({ kind: "retry", reason: "tests failed (exit 2): assert 1 == 2" });
    e.test.outputTail = "";
    expect(decide(e, limits)).toMatchObject({ reason: "tests failed (exit 2): no output" });
  });

  it("rejects a diff over the limit but allows exactly the limit", () => {
    const e = good();
    e.fix.linesChanged = 61;
    expect(decide(e, limits)).toEqual({ kind: "retry", reason: "diff too large: 61 lines changed, limit 60" });
    e.fix.linesChanged = 60;
    expect(decide(e, limits).kind).toBe("advance");
  });

  it("rejects when the target issue is still reported", () => {
    const e = good();
    e.scan.targetStillPresent = true;
    expect(decide(e, limits)).toEqual({ kind: "retry", reason: "SonarQube still reports python:S1128 at a.py" });
  });

  it("rejects new issues and lists at most 3", () => {
    const e = good();
    e.scan.newIssues = [issue(1), issue(2), issue(3), issue(4), { rule: "x", path: "p", line: null, message: "m" }];
    expect(decide(e, limits)).toEqual({ kind: "retry", reason: "the fix introduced 5 new issue(s): r1 at f1.py:1, r2 at f2.py:2, r3 at f3.py:3" });
    e.scan.newIssues = [{ rule: "x", path: "p", line: null, message: "m" }];
    expect(decide(e, limits)).toMatchObject({ reason: "the fix introduced 1 new issue(s): x at p" });
  });

  it("applies the rules in order", () => {
    const e = good();
    e.test = { passed: false, exitCode: 1, outputTail: "boom" };
    e.fix.linesChanged = 999;
    e.scan.targetStillPresent = true;
    e.scan.newIssues = [issue(1)];
    expect((decide(e, limits) as { reason: string }).reason).toMatch(/^tests failed/);
    e.test.passed = true;
    expect((decide(e, limits) as { reason: string }).reason).toMatch(/^diff too large/);
    e.fix.linesChanged = 1;
    expect((decide(e, limits) as { reason: string }).reason).toMatch(/^SonarQube still reports/);
    e.scan.targetStillPresent = false;
    expect((decide(e, limits) as { reason: string }).reason).toMatch(/^the fix introduced/);
  });
});
