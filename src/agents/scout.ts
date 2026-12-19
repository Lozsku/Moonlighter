import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.js";
import type { RunLog } from "../log/runlog.js";
import type { SonarClient } from "../sonar/client.js";
import { filePath, parseEffort } from "../sonar/effort.js";
import type { SonarHotspot, SonarImpact, SonarIssue } from "../sonar/types.js";
import { enqueue, skip } from "../state/queue.js";
import { getRun, setGate } from "../state/runs.js";
import type { NewJob } from "../state/types.js";

export interface ScoutPolicy {
  denyRules: readonly string[];
  allowRules: readonly string[];
  skipSecurity: boolean;
  maxEffortMinutes: number;
}

export type Classification = { action: "enqueue"; rank: number } | { action: "skip"; reason: string };

export interface ScoutSummary {
  found: number;
  enqueued: number;
  skipped: number;
  hotspots: number;
  gate: string;
}

const WEIGHTS: Record<string, number> = { BLOCKER: 5, HIGH: 4, MEDIUM: 3, LOW: 2, INFO: 1 };
const DEFAULT_EFFORT_MINUTES = 30;

function weightOf(severity: string): number {
  return WEIGHTS[severity] ?? 1;
}

export function severityWeight(impacts: readonly SonarImpact[]): number {
  return impacts.reduce((max, i) => Math.max(max, weightOf(i.severity)), 1);
}

function topSeverity(impacts: readonly SonarImpact[]): string {
  const best = impacts.reduce<SonarImpact | null>(
    (acc, i) => (acc === null || weightOf(i.severity) > weightOf(acc.severity) ? i : acc),
    null,
  );
  return best?.severity ?? "INFO";
}

export function rankIssue(issue: SonarIssue): number {
  const effort = parseEffort(issue.effort) ?? DEFAULT_EFFORT_MINUTES;
  return severityWeight(issue.impacts) * 100 - Math.min(effort, 99);
}

function skipReason(issue: SonarIssue, policy: ScoutPolicy): string | null {
  if (policy.skipSecurity && issue.impacts.some((i) => i.softwareQuality === "SECURITY")) {
    return "security issue: needs human review";
  }
  if (policy.denyRules.includes(issue.rule)) return `rule on deny list: ${issue.rule}`;
  if (policy.allowRules.length > 0 && !policy.allowRules.includes(issue.rule)) return "rule not on allow list";
  const effort = parseEffort(issue.effort);
  if (effort !== null && effort > policy.maxEffortMinutes) {
    return `estimated effort ${effort}min is over the ${policy.maxEffortMinutes}min limit for unattended fixes`;
  }
  return null;
}

export function classifyIssue(issue: SonarIssue, policy: ScoutPolicy): Classification {
  const reason = skipReason(issue, policy);
  return reason === null ? { action: "enqueue", rank: rankIssue(issue) } : { action: "skip", reason };
}

export function toNewJob(issue: SonarIssue, rank: number): NewJob {
  return {
    issueKey: issue.key,
    rule: issue.rule,
    file: filePath(issue.component),
    line: issue.line ?? null,
    severity: topSeverity(issue.impacts),
    effort: parseEffort(issue.effort),
    rank,
    message: issue.message,
  };
}

export function hotspotToJob(hotspot: SonarHotspot): NewJob {
  return {
    issueKey: hotspot.key,
    rule: hotspot.ruleKey,
    file: filePath(hotspot.component),
    line: hotspot.line ?? null,
    severity: hotspot.vulnerabilityProbability,
    effort: null,
    rank: 0,
    message: hotspot.message,
  };
}

export const HOTSPOT_REASON = "security hotspot: needs human review";

export interface ScoutDeps {
  client: Pick<SonarClient, "searchOpenIssues" | "searchHotspotsToReview" | "qualityGateStatus">;
  db: DatabaseSync;
  runId: string;
  log: RunLog;
  config: Pick<Config, "target" | "limits" | "scout">;
}

function policyOf(config: ScoutDeps["config"]): ScoutPolicy {
  return { ...config.scout, maxEffortMinutes: config.limits.maxEffortMinutes };
}

function recordIssues(deps: ScoutDeps, issues: SonarIssue[]): { enqueued: number; skipped: number } {
  const policy = policyOf(deps.config);
  let enqueued = 0;
  for (const issue of issues) {
    const verdict = classifyIssue(issue, policy);
    if (verdict.action === "enqueue") {
      enqueue(deps.db, deps.runId, toNewJob(issue, verdict.rank));
      enqueued++;
    } else {
      skip(deps.db, deps.runId, toNewJob(issue, 0), verdict.reason);
    }
  }
  return { enqueued, skipped: issues.length - enqueued };
}

function recordGateOnce(deps: ScoutDeps, gate: string): void {
  if (getRun(deps.db, deps.runId)?.gateBefore == null) setGate(deps.db, deps.runId, "before", gate);
}

async function scan(deps: ScoutDeps): Promise<ScoutSummary> {
  const key = deps.config.target.sonarProjectKey;
  const issues = await deps.client.searchOpenIssues(key);
  const hotspots = await deps.client.searchHotspotsToReview(key);
  const gate = await deps.client.qualityGateStatus(key);
  const counts = recordIssues(deps, issues);
  for (const hotspot of hotspots) skip(deps.db, deps.runId, hotspotToJob(hotspot), HOTSPOT_REASON);
  recordGateOnce(deps, gate);
  return { found: issues.length, ...counts, hotspots: hotspots.length, gate };
}

export async function runScout(deps: ScoutDeps): Promise<ScoutSummary> {
  const base = { agent: "scout", jobId: null, step: "scan_issues" };
  const summary = await deps.log.time(base, () => scan(deps));
  deps.log.write({ ...base, outcome: "ok", durationMs: null, detail: { ...summary } });
  return summary;
}
