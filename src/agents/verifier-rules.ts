import type { StepOutcome } from "../runner/types.js";

export interface TestEvidence {
  passed: boolean;
  exitCode: number;
  outputTail: string;
}

export interface NewIssueRef {
  rule: string;
  path: string;
  line: number | null;
  message: string;
}

export interface ScanEvidence {
  rule: string;
  path: string;
  targetStillPresent: boolean;
  newIssues: NewIssueRef[];
}

export interface FixEvidence {
  linesChanged: number;
}

export interface Evidence {
  test: TestEvidence;
  scan: ScanEvidence;
  fix: FixEvidence;
}

export interface DecideLimits {
  maxDiffLines: number;
}

const MAX_LISTED = 3;

function lastLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return lines.at(-1) ?? "no output";
}

const where = (i: NewIssueRef): string => `${i.rule} at ${i.path}${i.line === null ? "" : `:${i.line}`}`;

type Check = (e: Evidence, limits: DecideLimits) => string | null;

/** Rejection rules in priority order: the first one that fires is the reason. */
const REJECTIONS: Check[] = [
  (e) => (e.test.passed ? null : `tests failed (exit ${e.test.exitCode}): ${lastLine(e.test.outputTail)}`),
  (e, l) =>
    e.fix.linesChanged > l.maxDiffLines ? `diff too large: ${e.fix.linesChanged} lines changed, limit ${l.maxDiffLines}` : null,
  (e) => (e.scan.targetStillPresent ? `SonarQube still reports ${e.scan.rule} at ${e.scan.path}` : null),
  (e) => {
    const n = e.scan.newIssues.length;
    if (n === 0) return null;
    return `the fix introduced ${n} new issue(s): ${e.scan.newIssues.slice(0, MAX_LISTED).map(where).join(", ")}`;
  },
];

export function acceptedChecks(e: Evidence): string[] {
  return ["tests passed", `SonarQube no longer reports ${e.scan.rule}`, "0 new issues", `diff: ${e.fix.linesChanged} lines`];
}

/** Pure verdict from the evidence of the test, scan and fix steps. */
export function decide(evidence: Evidence, limits: DecideLimits): StepOutcome {
  for (const check of REJECTIONS) {
    const reason = check(evidence, limits);
    if (reason !== null) return { kind: "retry", reason };
  }
  return { kind: "advance", result: { verdict: "accepted", checks: acceptedChecks(evidence) } };
}
