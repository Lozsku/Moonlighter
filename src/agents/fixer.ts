import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import type { Config } from "../config.js";
import { DEFAULT_LIMIT_PATTERNS } from "../config.js";
import { TransientError } from "../guardrails/retry.js";
import { PlanLimitError, matchesLimit, parseResetTime } from "../runner/cooldown.js";
import { assertSafeBranch, branchName, commitAll, diffStat, diffText, ensureClone, prepareBranch } from "../git/repo.js";
import { ModelUnavailableError, askModel } from "../model/agent.js";
import type { AskModelOptions } from "../model/agent.js";
import type { StepContext, StepOutcome } from "../runner/types.js";
import type { SonarRule } from "../sonar/types.js";
import { setJobFields } from "../state/queue.js";
import { addUsage } from "../state/runs.js";
import type { Job } from "../state/types.js";

const MAX_RULE_CHARS = 3000;
const MAX_DIFF_CHARS = 6000;
const MAX_EXPLANATION_CHARS = 120;
const PREVIEW_CHARS = 200000;
const TIRION_PROMPT = "Fix the SonarQube issue described in the input below.";
const TRANSIENT_EXIT_CODE = 75;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const location = (job: Pick<Job, "file" | "line">): string => (job.line === null ? job.file : `${job.file}:${job.line}`);

export function buildFixTask(job: Job, rule: SonarRule, lastReason: string | null): string {
  const lines = [
    "SonarQube issue to fix:",
    `Rule: ${job.rule} (${rule.name})`,
    `File: ${location(job)}`,
    `Message: ${job.message}`,
    "",
    "Rule description:",
    clip(rule.description, MAX_RULE_CHARS),
    "",
    "Make the smallest change that fixes exactly this issue. Change only what this fix needs, normally just this file. " +
      "Keep behaviour the same. Do not commit. Do not read or list any .env or .env.example file.",
  ];
  if (lastReason) lines.push("", `A previous attempt was rejected because: ${lastReason}. Avoid that.`);
  return lines.join("\n");
}

export interface TirionResult {
  ok: boolean;
  sessionId: string | null;
  tokens: number;
  estimatedUsd: number;
  error: string | null;
  exitCode: number;
  finalText: string;
}

interface RunTirionOptions {
  task: string;
  workDir: string;
  cfg: Pick<Config, "tirion">;
  runner?: Pick<CommandSubagentRunner, "run">;
  /** Extra variables for the child; it inherits nothing else (for example Tirion's own provider key). */
  env?: Record<string, string>;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const asStr = (v: unknown): string | null => (typeof v === "string" ? v : null);
const asNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Parses Tirion's result JSON from stdout, tolerating text before or after the object. */
export function parseTirionOutput(stdout: string): Json | null {
  const candidates = [stdout.trim(), stdout.slice(stdout.indexOf("{"), stdout.lastIndexOf("}") + 1)];
  for (const text of candidates) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isObj(parsed)) return parsed;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function toTirionResult(json: Json | null, exitCode: number, stderr: string): TirionResult {
  if (!json) {
    return { ok: false, sessionId: null, tokens: 0, estimatedUsd: 0, exitCode, finalText: "", error: `Tirion printed no result JSON: ${clip(stderr.trim(), 300)}` };
  }
  const outcome = isObj(json.outcome) ? json.outcome : {};
  const turn = isObj(json.usage) && isObj(json.usage.turn) ? json.usage.turn : {};
  const completed = outcome.status === "completed" && exitCode === 0;
  const error = completed ? null : (asStr(json.error) ?? `Tirion ended with status ${String(outcome.status)} (exit ${exitCode})`);
  return {
    ok: completed,
    sessionId: asStr(json.session_id),
    tokens: asNum(turn.input_tokens) + asNum(turn.output_tokens),
    estimatedUsd: asNum(turn.estimated_usd_micros) / 1_000_000,
    error,
    exitCode,
    finalText: asStr(json.final_text) ?? "",
  };
}

/** The Claude plan sign-in reads the macOS keychain, which needs these. They are not secrets. */
function passthroughEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["USER", "LOGNAME", "SHELL"]) {
    const value = process.env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export async function runTirion(opts: RunTirionOptions): Promise<TirionResult> {
  const { timeoutSeconds, command } = opts.cfg.tirion;
  const workDir = resolve(opts.workDir);
  const profile = createShellSubagentProfile({
    id: "tirion",
    name: "Tirion",
    command,
    args: ["--cd", workDir, "--format", "result-json", "--timeout", String(timeoutSeconds), "--prompt", TIRION_PROMPT],
    env: { ...passthroughEnv(), ...(opts.env ?? {}) },
    timeoutMs: (timeoutSeconds + 60) * 1000,
  });
  const runner = opts.runner ?? new CommandSubagentRunner({ previewChars: PREVIEW_CHARS });
  const sandbox = new LocalSandbox({ mode: "local", root: workDir, inheritEnv: false });
  const result = await runner.run({ task: opts.task, profile, sandbox });
  if (result.exitCode === TRANSIENT_EXIT_CODE || result.status === "timed_out") {
    throw new TransientError(`Tirion ${result.status === "timed_out" ? "timed out" : "lost its provider connection"} (exit ${result.exitCode}); safe to rerun`);
  }
  return toTirionResult(parseTirionOutput(result.stdout), result.exitCode, result.stderr);
}

export interface FixerDeps {
  db: DatabaseSync;
  cfg: Pick<Config, "target" | "tirion" | "model" | "limits">;
  client: { showRule(key: string): Promise<SonarRule> };
  runner?: Pick<CommandSubagentRunner, "run">;
  cloneUrl?: string;
  tirionEnv?: Record<string, string>;
  providers?: AskModelOptions["providers"];
}

type Explanation = { text: string; tokens: number; source: "model" | "fallback" };

const EXPLAIN_INSTRUCTIONS =
  `You are the Fixer. Write ONE plain line of at most ${MAX_EXPLANATION_CHARS} characters explaining what the change does to fix the SonarQube issue. ` +
  "No markdown, no quotes, no preamble.";

async function explain(deps: FixerDeps, job: Job, rule: SonarRule, diff: string): Promise<Explanation> {
  const fallback = `Fixed ${rule.name} (${job.rule}) in ${location(job)}.`;
  const input = `Issue: ${job.rule} (${rule.name}) at ${location(job)}: ${job.message}\n\nDiff:\n${clip(diff, MAX_DIFF_CHARS)}`;
  try {
    const answer = await askModel({
      name: "Fixer",
      modelId: deps.cfg.model.id,
      instructions: EXPLAIN_INSTRUCTIONS,
      input,
      maxTokens: deps.cfg.limits.maxTokensPerAgentCall,
      ...(deps.providers ? { providers: deps.providers } : {}),
    });
    const line = clip(answer.text.split("\n")[0]?.trim() ?? "", MAX_EXPLANATION_CHARS);
    return line ? { text: line, tokens: answer.tokens, source: "model" } : { text: fallback, tokens: answer.tokens, source: "fallback" };
  } catch (err) {
    if (!(err instanceof ModelUnavailableError)) throw err;
    return { text: fallback, tokens: 0, source: "fallback" };
  }
}

/** Tirion failed with one of the known plan-limit messages: stop and let the run cool down. */
function throwIfPlanLimit(deps: FixerDeps, runId: string, tirion: TirionResult): void {
  const text = tirion.error ?? "";
  if (tirion.ok || !matchesLimit(text, deps.cfg.tirion.limitPatterns ?? DEFAULT_LIMIT_PATTERNS)) return;
  addUsage(deps.db, runId, tirion.tokens, tirion.estimatedUsd);
  throw new PlanLimitError(clip(text.trim(), 300), parseResetTime(text, new Date()));
}

async function noChange(deps: FixerDeps, runId: string, tirion: TirionResult): Promise<StepOutcome> {
  addUsage(deps.db, runId, tirion.tokens, tirion.estimatedUsd);
  if (!tirion.ok) throw new Error(`Tirion failed: ${clip((tirion.error ?? "unknown error").trim(), 300)}`);
  const why = clip((tirion.error ?? tirion.finalText).trim() || "no explanation given", 200);
  return { kind: "finish", status: "needs_human", reason: `Tirion made no change: ${why}` };
}

export function fixStep(deps: FixerDeps): (ctx: StepContext) => Promise<StepOutcome> {
  const { target } = deps.cfg;
  return async ({ job, lastReason, runId }) => {
    const branch = branchName(job);
    assertSafeBranch(branch, target.baseBranch);
    await ensureClone(deps.cfg, deps.cloneUrl ? { cloneUrl: deps.cloneUrl } : {});
    await prepareBranch(target.workDir, branch, target.baseBranch);
    const rule = await deps.client.showRule(job.rule);
    const tirion = await runTirion({
      task: buildFixTask(job, rule, lastReason),
      workDir: target.workDir,
      cfg: deps.cfg,
      ...(deps.runner ? { runner: deps.runner } : {}),
      ...(deps.tirionEnv ? { env: deps.tirionEnv } : {}),
    });
    throwIfPlanLimit(deps, runId, tirion);
    const base = `origin/${target.baseBranch}`;
    const stat = await diffStat(target.workDir, base);
    if (stat.linesChanged === 0) return noChange(deps, runId, tirion);
    const commit = await commitAll(target.workDir, `moonlighter: fix ${job.rule} in ${job.file}`);
    const note = await explain(deps, job, rule, await diffText(target.workDir, base, MAX_DIFF_CHARS));
    setJobFields(deps.db, job.id, { branch, explanation: note.text });
    addUsage(deps.db, runId, tirion.tokens + note.tokens, tirion.estimatedUsd);
    return {
      kind: "advance",
      result: {
        branch,
        commit,
        files: stat.files,
        linesChanged: stat.linesChanged,
        tirionSession: tirion.sessionId,
        tirionTokens: tirion.tokens,
        explanationSource: note.source,
      },
    };
  };
}
