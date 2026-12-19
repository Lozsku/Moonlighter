import { filePath } from "../sonar/effort.js";
import type { SonarIssue } from "../sonar/types.js";

export interface IssueRef {
  rule: string;
  path: string;
  line?: number;
  hash?: string;
  message: string;
}

export const toRef = (issue: SonarIssue): IssueRef => ({
  rule: issue.rule,
  path: filePath(issue.component),
  message: issue.message,
  ...(issue.line === undefined ? {} : { line: issue.line }),
  ...(issue.hash === undefined ? {} : { hash: issue.hash }),
});

/** Same rule and path, and the same line hash (or, when either side has no hash, the same message). */
export function sameIssue(a: IssueRef, b: IssueRef): boolean {
  if (a.rule !== b.rule || a.path !== b.path) return false;
  return a.hash && b.hash ? a.hash === b.hash : a.message === b.message;
}

/** Multiset difference: each baseline issue cancels at most one issue in `after`. */
export function newIssues(after: IssueRef[], baseline: IssueRef[]): IssueRef[] {
  const free = [...baseline];
  const fresh: IssueRef[] = [];
  for (const issue of after) {
    const at = free.findIndex((b) => sameIssue(issue, b));
    if (at === -1) fresh.push(issue);
    else free.splice(at, 1);
  }
  return fresh;
}

/**
 * The target is still there when the fix did not lower the count of look-alikes of the original.
 * (Two identical issues before and one after means one was fixed.)
 */
export function targetStillPresent(original: IssueRef, baseline: IssueRef[], after: IssueRef[]): boolean {
  const before = Math.max(1, baseline.filter((b) => sameIssue(original, b)).length);
  return after.filter((a) => sameIssue(original, a)).length >= before;
}
