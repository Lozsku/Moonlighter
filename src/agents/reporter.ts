import { renameSync, rmSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.js";
import { RunLog, readRunLog } from "../log/runlog.js";
import type { LogEntry } from "../log/runlog.js";
import { ModelUnavailableError, askModel } from "../model/agent.js";
import type { AskModelOptions } from "../model/agent.js";
import type { SonarClient } from "../sonar/client.js";
import { listJobs } from "../state/queue.js";
import { getRun, setGate } from "../state/runs.js";
import type { Job, JobStatus, Run, RunStatus } from "../state/types.js";
import { HOTSPOT_REASON } from "./scout.js";

export interface ReportJob {
  id: number;
  issueKey: string;
  rule: string;
  file: string;
  line: number | null;
  message: string;
  explanation: string | null;
  reason: string | null;
  attempts: number;
  prUrl: string | null;
  branch: string | null;
  dryRun: boolean;
  /** The explanation is the deterministic fallback, not model-written. */
  fallbackExplanation: boolean;
}

export interface SkipGroup {
  reason: string;
  count: number;
}

export interface ReportRun {
  id: string;
  startedAt: string;
  endedAt: string | null;
  status: RunStatus;
  stopReason: string | null;
  restarts: number;
  gateBefore: string | null;
  gateAfter: string | null;
  tokens: number;
  costUsd: number;
  pauses: number;
  pausedMs: number;
}

export interface ReportData {
  run: ReportRun;
  /** The run used the simulation handlers (marked in the log), not real work. */
  simulated: boolean;
  /** Issues the scout found, from the log; null if the scan never finished. */
  found: number | null;
  heartbeats: number;
  longestGapMs: number | null;
  lastEntryAt: string | null;
  restartTimes: string[];
  fixed: ReportJob[];
  /** Jobs done by an earlier run (not handled in this one). */
  fixedEarlier: number;
  /** The subset of `fixed` that was rejected at least once first. */
  rejectedThenFixed: ReportJob[];
  needsHuman: ReportJob[];
  failed: ReportJob[];
  skipped: SkipGroup[];
  skippedCount: number;
  hotspots: ReportJob[];
  queued: number;
  /** limits.minMinutesBetweenFixes of the run; 0 = not paced. */
  paceMinutes: number;
  logFile: string;
  sonarUrl: string | null;
}

export interface CollectOptions {
  now?: () => Date;
  sonarUrl?: string | null;
  paceMinutes?: number;
  /** The run is ending right now (its row is not finished yet): use `now` as the end and this stop reason. */
  ending?: { stopReason: string | null };
}

const FINAL: readonly JobStatus[] = ["done", "needs_human", "failed", "skipped"];
const MAX_LISTED_HOTSPOTS = 5;

// ---------------------------------------------------------------- text helpers

const SECRET =
  /\b(?:ghp|gho|ghs|ghu|sqp|sqa|squ)_[A-Za-z0-9]{12,}|\bgithub_pat_\w{12,}|\bsk-[A-Za-z0-9_-]{12,}|\bAIza[\w-]{20,}|Bearer\s+\S+|\b(?:token|api[-_]?key|secret|password)=\S+/gi;

/** Masks anything that looks like a credential. */
export function redact(text: string): string {
  return text.replace(SECRET, "[redacted]");
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** One safe, short line of text. */
export function plain(text: string, max: number): string {
  return clip(redact(text).replace(/\s+/g, " ").trim(), max);
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const pad2 = (n: number): string => String(n).padStart(2, "0");
const clock = (d: Date): string => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const day = (d: Date): string => d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const stamp = (d: Date): string => `${day(d)} ${clock(d)}`;

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h}h ${pad2(m)}m`;
  if (m > 0) return `${m}m ${pad2(total % 60)}s`;
  return `${total}s`;
}

function ordinal(n: number): string {
  const suffixes = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${suffixes[(v - 20) % 10] ?? suffixes[v] ?? suffixes[0]}`;
}

const where = (job: ReportJob): string => `\`${job.file}${job.line === null ? "" : `:${job.line}`}\``;

// ---------------------------------------------------------------- collecting

function runInfo(run: Run, opts: CollectOptions, now: () => Date): ReportRun {
  const ending = opts.ending !== undefined && run.endedAt === null;
  const stopReason = run.stopReason ?? (ending ? (opts.ending?.stopReason ?? null) : null);
  return {
    id: run.id,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? (ending ? now().toISOString() : null),
    status: ending ? (stopReason ? "stopped" : "finished") : run.status,
    stopReason,
    restarts: run.restarts,
    gateBefore: run.gateBefore,
    gateAfter: run.gateAfter,
    tokens: run.tokens,
    costUsd: run.costUsd,
    pauses: run.pauses,
    pausedMs: run.pausedMs,
  };
}

function largestGap(times: number[]): number | null {
  if (times.length < 2) return null;
  return times.slice(1).reduce((max, t, i) => Math.max(max, t - (times[i] as number)), 0);
}

function logStats(entries: LogEntry[]) {
  const times = entries.map((e) => Date.parse(e.ts)).filter(Number.isFinite);
  return {
    heartbeats: entries.filter((e) => e.outcome === "heartbeat").length,
    longestGapMs: largestGap(times),
    lastEntryAt: entries.length ? (entries[entries.length - 1] as LogEntry).ts : null,
    restartTimes: entries.filter((e) => e.step === "run" && e.outcome === "resumed").map((e) => e.ts),
  };
}

function foundIssues(entries: LogEntry[]): number | null {
  const scan = entries.findLast((e) => e.agent === "scout" && e.step === "scan_issues" && e.outcome === "ok" && typeof e.detail?.found === "number");
  return scan ? (scan.detail?.found as number) : null;
}

function toReportJob(job: Job): ReportJob {
  const pr = job.results.open_pr;
  const dryRun = isObj(pr) && pr.dryRun === true;
  const dryBranch = isObj(pr) && typeof pr.branch === "string" ? pr.branch : null;
  const fix = job.results.fix;
  return {
    fallbackExplanation: isObj(fix) && fix.explanationSource === "fallback",
    id: job.id,
    issueKey: job.issueKey,
    rule: job.rule,
    file: job.file,
    line: job.line,
    message: job.message,
    explanation: job.explanation,
    reason: job.lastReason,
    attempts: job.attempts,
    prUrl: job.prUrl,
    branch: job.branch ?? (dryRun ? dryBranch : null),
    dryRun,
  };
}

/** Jobs updated during the run window, plus every job this run brought to a final state. */
function touchedBy(jobs: Job[], run: ReportRun): Job[] {
  const start = Date.parse(run.startedAt);
  const end = run.endedAt === null ? Infinity : Date.parse(run.endedAt);
  return jobs.filter((job) => {
    const at = Date.parse(job.updatedAt);
    return (at >= start && at <= end) || (FINAL.includes(job.status) && job.runId === run.id);
  });
}

function groupReasons(jobs: ReportJob[]): SkipGroup[] {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const reason = job.reason ?? "no reason recorded";
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function groupJobs(touched: Job[], all: Job[]) {
  const by = (status: JobStatus): ReportJob[] => touched.filter((j) => j.status === status).map(toReportJob);
  const skipped = all.filter((j) => j.status === "skipped").map(toReportJob);
  const fixed = by("done");
  const touchedIds = new Set(touched.map((j) => j.id));
  const plainSkips = skipped.filter((j) => j.reason !== HOTSPOT_REASON);
  return {
    fixed,
    fixedEarlier: all.filter((j) => j.status === "done" && !touchedIds.has(j.id)).length,
    rejectedThenFixed: fixed.filter((j) => j.attempts > 0),
    needsHuman: by("needs_human"),
    failed: by("failed"),
    skipped: groupReasons(plainSkips),
    skippedCount: plainSkips.length,
    hotspots: skipped.filter((j) => j.reason === HOTSPOT_REASON),
    queued: all.filter((j) => j.status === "queued" || j.status === "in_progress").length,
  };
}

/** Builds the report from SQLite and the JSONL log only, so it works after a crash. */
export function collectReport(db: DatabaseSync, runId: string, logPath: string, opts: CollectOptions = {}): ReportData {
  const row = getRun(db, runId);
  if (!row) throw new Error(`Run not found: ${runId}`);
  const run = runInfo(row, opts, opts.now ?? (() => new Date()));
  const entries = readRunLog(logPath);
  const all = listJobs(db);
  return {
    run,
    simulated: entries.some((e) => e.step === "run" && e.detail?.simulated === true),
    found: foundIssues(entries),
    ...logStats(entries),
    ...groupJobs(touchedBy(all, run), all),
    paceMinutes: opts.paceMinutes ?? 0,
    logFile: `runs/${runId}.jsonl`,
    sonarUrl: opts.sonarUrl ?? null,
  };
}

// ---------------------------------------------------------------- rendering

function gateLabel(gate: string | null): string {
  const icons: Record<string, string> = { OK: "✅ OK", ERROR: "❌ ERROR", WARN: "⚠️ WARN" };
  return gate === null ? "n/a" : (icons[gate] ?? gate);
}

function usageText(run: ReportRun): string {
  if (run.tokens === 0 && run.costUsd === 0) return "not recorded";
  const cost = run.costUsd > 0 && run.costUsd < 0.01 ? "<$0.01" : `$${run.costUsd.toFixed(2)}`;
  return `${run.tokens.toLocaleString("en-US")} tokens · ≈ ${cost}`;
}

function windowText(data: ReportData): string {
  const { startedAt, endedAt } = data.run;
  const start = new Date(startedAt);
  if (endedAt === null) {
    const last = data.lastEntryAt === null ? "" : ` (last activity ${clock(new Date(data.lastEntryAt))})`;
    return `${stamp(start)} → not ended${last}`;
  }
  const end = new Date(endedAt);
  const endText = day(end) === day(start) ? clock(end) : stamp(end);
  return `${stamp(start)} → ${endText} (${formatDuration(end.getTime() - start.getTime())})`;
}

function needsYou(data: ReportData): number {
  return data.needsHuman.length + data.failed.length;
}

const fixedOf = (n: number, found: number | null): string => (found === null ? plural(n, "issue") : `${n} of ${plural(found, "issue")}`);

function headline(data: ReportData): string {
  const n = data.fixed.length;
  const found = data.found;
  const dry = n > 0 && data.fixed.every((j) => j.dryRun) ? " (dry run: no PRs opened)" : "";
  if (n > 0 && dry === "" && data.queued === 0 && needsYou(data) === 0) {
    const clear = `Fixed ${plural(n, "issue")} tonight. Every fixable issue now has a PR.`;
    return data.simulated ? `${clear} (simulation)` : clear;
  }
  const lead = n === 0 ? `Nothing fixed this time${found === null ? "" : ` (0 of ${plural(found, "issue")})`}.` : `Fixed ${fixedOf(n, found)} while you slept${dry}.`;
  const need = needsYou(data);
  const text = need === 0 ? lead : `${lead} ${need} ${need === 1 ? "needs" : "need"} you.`;
  return data.simulated ? `${text} (simulation)` : text;
}

function glanceRows(data: ReportData): string[][] {
  const { run } = data;
  const counts = [
    `${data.found ?? "?"} found`,
    `${data.fixed.length} fixed tonight`,
    ...(data.fixedEarlier > 0 ? [`${data.fixedEarlier} fixed earlier`] : []),
    `${needsYou(data)} need you`,
    `${data.skippedCount + data.hotspots.length} skipped`,
    `${data.queued} left`,
  ];
  return [
    ["Window", windowText(data)],
    ["Restarts survived", String(run.restarts)],
    ["Quality gate", `${gateLabel(run.gateBefore)} → ${gateLabel(run.gateAfter)}`],
    ["Issues", counts.join(" · ")],
    ["Tokens and cost", usageText(run)],
  ];
}

function glance(data: ReportData): string[] {
  const rows = glanceRows(data).map(([label, value]) => `| ${label} | ${value} |`);
  return ["## At a glance", "", "| | |", "|---|---|", ...rows];
}

function prLink(url: string): string {
  const number = /\/pull\/(\d+)/.exec(url)?.[1];
  return `[PR ${number ? `#${number}` : "link"}](${url})`;
}

function fixRef(job: ReportJob): string {
  if (job.prUrl) return prLink(job.prUrl);
  return `${job.dryRun ? "dry run: " : ""}branch \`${job.branch ?? "unknown"}\``;
}

function fixedLine(job: ReportJob): string {
  const retry = job.attempts > 0 ? ` (accepted on ${ordinal(job.attempts + 1)} attempt)` : "";
  const text = job.fallbackExplanation ? "" : `${plain(job.explanation ?? job.message, 160)} · `;
  return `- ${fixRef(job)}: ${text}\`${job.rule}\` at ${where(job)}${retry}`;
}

const API_RULES: Record<string, "rename" | "param"> = { "python:S1542": "rename", "python:S100": "rename", "python:S1172": "param" };

/** One line naming PRs that rename a public function or drop a parameter: mergeable, but callers elsewhere may break. */
function worthALook(fixed: ReportJob[]): string[] {
  const numbers = (kind: "rename" | "param"): string[] =>
    fixed.filter((j) => API_RULES[j.rule] === kind && j.prUrl).flatMap((j) => /\/pull\/(\d+)/.exec(j.prUrl as string)?.[1] ?? []).map((n) => `#${n}`);
  const part = (kind: "rename" | "param", one: string, many: string): string[] => {
    const prs = numbers(kind);
    if (prs.length === 0) return [];
    return [prs.length === 1 ? `PR ${prs[0]} ${one}` : `PRs ${prs.join(", ")} ${many}`];
  };
  const parts = [...part("rename", "renames a public function", "rename public functions"), ...part("param", "removes a function parameter", "remove function parameters")];
  return parts.length === 0 ? [] : [`- ⚠️ Worth a human look: ${parts.join("; ")}`];
}

function needsLine(job: ReportJob, label: string): string {
  return `- \`${job.rule}\` at ${where(job)}: ${label}${plain(job.reason ?? "no reason recorded", 200)}`;
}

function section(title: string, lines: string[], count = lines.length): string[] {
  return lines.length === 0 ? [] : [`## ${title} (${count})`, "", ...lines];
}

function hotspotLine(hotspots: ReportJob[]): string[] {
  if (hotspots.length === 0) return [];
  const listed = hotspots.slice(0, MAX_LISTED_HOTSPOTS).map((j) => `\`${j.rule}\` at ${where(j)}`);
  const more = hotspots.length > listed.length ? `, +${hotspots.length - listed.length} more` : "";
  return [`- 🔒 Security hotspots ×${hotspots.length}, left for a human: ${listed.join(", ")}${more}`];
}

function skippedLines(data: ReportData): string[] {
  const groups = data.skipped.map((g) => `- ${plain(g.reason, 160)}${g.count > 1 ? ` ×${g.count}` : ""}`);
  return [...groups, ...hotspotLine(data.hotspots)];
}

function stopText(data: ReportData): string {
  const { run } = data;
  if (run.endedAt === null) return "The run has not ended: it is still going, or it was interrupted.";
  if (!run.stopReason || /^queue empty/i.test(run.stopReason)) return "Queue empty: nothing left to try.";
  if (run.stopReason.startsWith("deadline reached")) {
    const later = run.stopReason.includes("fix limit hit earlier") ? "; fix limit hit earlier" : "";
    return `Worked until the deadline (${clock(new Date(run.endedAt))} local)${later}`;
  }
  return `Stopped early: ${plain(run.stopReason, 200)}`;
}

function restartText(data: ReportData): string[] {
  if (data.run.restarts === 0) return [];
  const times = data.restartTimes.map((t) => clock(new Date(t)));
  return [`Survived ${plural(data.run.restarts, "restart")}${times.length ? ` (resumed at ${times.join(", ")})` : ""}.`];
}

function pauseText(data: ReportData): string[] {
  const { pauses, pausedMs } = data.run;
  if (pauses === 0) return [];
  return [`Paused ${plural(pauses, "time")} (${Math.round(pausedMs / 60000)} min) for plan limits or failures.`];
}

function nightLines(data: ReportData): string[] {
  const gap = data.longestGapMs === null ? [] : [`Longest silent gap: ${formatDuration(data.longestGapMs)}.`];
  const beats = data.lastEntryAt === null ? [] : [`${plural(data.heartbeats, "heartbeat")} logged.`];
  const pace = data.paceMinutes > 0 ? [`Paced: at least ${data.paceMinutes} min between fixes`] : [];
  return [stopText(data), ...pace, ...beats, ...gap, ...restartText(data), ...pauseText(data)].map((t) => `- ${t}`);
}

function footer(data: ReportData): string[] {
  const links = [`Log: [${data.logFile}](${data.logFile})`];
  if (data.sonarUrl) links.push(`[SonarQube project](${data.sonarUrl})`);
  return ["---", `_${links.join(" · ")}_`];
}

function top(data: ReportData, summaryLine: string | null | undefined): string[] {
  const end = new Date(data.run.endedAt ?? data.run.startedAt);
  const date = end.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const quote = summaryLine ? ["", `> ${plain(summaryLine, 200)}`] : [];
  return ["# 🌙 Moonlighter morning report", "", `_${date} · run \`${data.run.id}\`_`, "", `**${headline(data)}**`, ...quote];
}

/** Pure: the same data always renders the same markdown. Empty sections are left out. */
export function renderReport(data: ReportData, summaryLine?: string | null): string {
  const needs = [...data.needsHuman.map((j) => needsLine(j, "")), ...data.failed.map((j) => needsLine(j, "failed: "))];
  const blocks = [
    top(data, summaryLine),
    glance(data),
    section("✅ Fixed", [...data.fixed.map(fixedLine), ...worthALook(data.fixed)], data.fixed.length),
    section("🙋 Needs you", needs),
    section("⏭️ Skipped on purpose", skippedLines(data), data.skippedCount + data.hotspots.length),
    ["## 🌙 How the night went", "", ...nightLines(data)],
    footer(data),
  ];
  return `${blocks.filter((b) => b.length > 0).map((b) => b.join("\n")).join("\n\n")}\n`;
}

// ---------------------------------------------------------------- summary line

const INSTRUCTIONS =
  "You write ONE friendly sentence, at most 160 characters, for the top of a morning report about an overnight code-fixing run. " +
  "Use only the counts and reasons you are given. Never include code, markdown or quotation marks.";

function summaryInput(data: ReportData): string {
  const reasons = [...data.needsHuman, ...data.failed].slice(0, 5).map((j) => `- ${j.rule}: ${plain(j.reason ?? "unknown", 100)}`);
  const skips = data.skipped.slice(0, 3).map((g) => `- skipped x${g.count}: ${plain(g.reason, 100)}`);
  return [
    headline(data),
    `Found ${data.found ?? "unknown"}, fixed tonight ${data.fixed.length}, fixed earlier ${data.fixedEarlier}, needs human ${data.needsHuman.length}, failed ${data.failed.length}, skipped ${data.skippedCount + data.hotspots.length}, queued ${data.queued}.`,
    `Stopped: ${data.run.stopReason ?? "queue empty"}. Restarts: ${data.run.restarts}.`,
    ...reasons,
    ...skips,
  ].join("\n");
}

function cleanSummary(text: string): string | null {
  const first = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const line = plain(first.replace(/^[>\s*_"'`]+|[*_"'`\s]+$/g, ""), 160);
  return line === "" ? null : line;
}

/** One friendly sentence from an Omega agent; null when no model is available. */
export async function summarize(
  data: ReportData,
  cfg: Pick<Config, "model" | "limits">,
  providers?: AskModelOptions["providers"],
): Promise<string | null> {
  try {
    const answer = await askModel({
      name: "Reporter",
      modelId: cfg.model.id,
      instructions: INSTRUCTIONS,
      input: summaryInput(data),
      maxTokens: cfg.limits.maxTokensPerAgentCall,
      ...(providers ? { providers } : {}),
    });
    return cleanSummary(answer.text);
  } catch (err) {
    if (err instanceof ModelUnavailableError) return null;
    throw err;
  }
}

// ---------------------------------------------------------------- writing

export interface WriteReportOptions {
  db: DatabaseSync;
  runId: string;
  logPath: string;
  outPath: string;
  cfg: Pick<Config, "model" | "limits" | "target">;
  client?: Pick<SonarClient, "qualityGateStatus">;
  providers?: AskModelOptions["providers"];
  ending?: CollectOptions["ending"];
  /** Leave out the model-written sentence (simulation never calls a model). */
  skipSummary?: boolean;
}

export function sonarProjectUrl(target: Pick<Config["target"], "sonarHost" | "sonarProjectKey">): string {
  return `${target.sonarHost.replace(/\/+$/, "")}/project/issues?id=${encodeURIComponent(target.sonarProjectKey)}`;
}

async function fillGateAfter(opts: WriteReportOptions, log: RunLog): Promise<void> {
  if (!opts.client || getRun(opts.db, opts.runId)?.gateAfter != null) return;
  try {
    setGate(opts.db, opts.runId, "after", await opts.client.qualityGateStatus(opts.cfg.target.sonarProjectKey));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.write({ agent: "reporter", jobId: null, step: "fetch_gate", outcome: "error", durationMs: null, detail: { message: plain(message, 200) } });
  }
}

function writeAtomically(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Fills in the final gate if needed, then writes outPath in one atomic step. Returns the path. */
export async function writeReport(opts: WriteReportOptions): Promise<string> {
  const log = new RunLog(opts.logPath, opts.runId);
  await fillGateAfter(opts, log);
  const data = collectReport(opts.db, opts.runId, opts.logPath, {
    sonarUrl: sonarProjectUrl(opts.cfg.target),
    paceMinutes: opts.cfg.limits.minMinutesBetweenFixes ?? 0,
    ...(opts.ending ? { ending: opts.ending } : {}),
  });
  writeAtomically(opts.outPath, renderReport(data, opts.skipSummary ? null : await summarize(data, opts.cfg, opts.providers)));
  log.write({ agent: "reporter", jobId: null, step: "write_report", outcome: "ok", durationMs: null, detail: { path: opts.outPath } });
  return opts.outPath;
}
