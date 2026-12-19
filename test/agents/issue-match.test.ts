import { describe, expect, it } from "vitest";
import { newIssues, sameIssue, targetStillPresent, toRef } from "../../src/agents/issue-match.js";
import type { IssueRef } from "../../src/agents/issue-match.js";

const ref = (over: Partial<IssueRef> = {}): IssueRef => ({ rule: "r", path: "a.py", message: "m", hash: "h1", line: 1, ...over });

describe("issue matching", () => {
  it("matches by hash even when the line moved or the message changed", () => {
    expect(sameIssue(ref({ line: 1 }), ref({ line: 40, message: "other" }))).toBe(true);
    expect(sameIssue(ref(), ref({ hash: "h2" }))).toBe(false);
    expect(sameIssue(ref(), ref({ path: "b.py" }))).toBe(false);
    expect(sameIssue(ref(), ref({ rule: "q" }))).toBe(false);
  });

  it("falls back to the message when either side has no hash", () => {
    const { hash: _h, ...bare } = ref();
    expect(sameIssue(bare, ref())).toBe(true);
    expect(sameIssue(bare, ref({ message: "x" }))).toBe(false);
  });

  it("toRef strips the project key prefix", () => {
    const issue = { key: "k", rule: "r", component: "proj-verify:src/a.py", project: "proj-verify", message: "m", impacts: [], hash: "h", line: 3 };
    expect(toRef(issue)).toEqual({ rule: "r", path: "src/a.py", message: "m", hash: "h", line: 3 });
  });

  it("uses multiset matching for duplicates", () => {
    const before = [ref(), ref()];
    expect(newIssues([ref(), ref(), ref()], before)).toHaveLength(1);
    expect(newIssues([ref()], before)).toHaveLength(0);
    expect(newIssues([ref({ hash: "z" })], before)).toHaveLength(1);
  });

  it("detects the target still present, counting duplicates", () => {
    const original = ref();
    expect(targetStillPresent(original, [ref()], [])).toBe(false);
    expect(targetStillPresent(original, [ref()], [ref({ line: 9 })])).toBe(true);
    expect(targetStillPresent(original, [ref(), ref()], [ref()])).toBe(false);
    expect(targetStillPresent(original, [], [ref()])).toBe(true);
    expect(targetStillPresent(original, [ref()], [ref({ hash: "other" })])).toBe(false);
  });
});
