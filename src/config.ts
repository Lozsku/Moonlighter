import { existsSync, readFileSync } from "node:fs";

export interface Config {
  target: {
    repoPath?: string;
    workDir: string;
    githubRepo: string;
    baseBranch: string;
    setupCommand: string;
    testCommand: string;
    sonarProjectKey: string;
    sonarHost: string;
  };
  tirion: { command: string; timeoutSeconds: number; limitPatterns: string[] };
  limits: {
    maxFixesPerNight: number;
    maxAttemptsPerIssue: number;
    maxDiffLines: number;
    maxEffortMinutes: number;
    budgetUsd: number;
    budgetTokens: number;
    maxTokensPerAgentCall: number;
    maxConsecutiveFailures: number;
    maxCooldowns: number;
    cooldownMinutes: number;
    idlePollMinutes: number;
    /** With --until: minimum minutes between the starts of two fixes. 0 = no pacing. */
    minMinutesBetweenFixes: number;
  };
  scout: { denyRules: string[]; allowRules: string[]; skipSecurity: boolean };
  model: { id: string };
  dryRun: boolean;
  paths: { stateDb: string; logDir: string };
  heartbeatSeconds: number;
  sonarToken: string;
  sonarOrganization: string;
  githubToken?: string;
}

type Env = Record<string, string | undefined>;
type Obj = Record<string, unknown>;

export const DEFAULT_LIMIT_PATTERNS: string[] = [
  "usage limit",
  "rate limit",
  "limit reached",
  "quota",
  "too many requests",
  "plan limit",
  "resets at",
];

const DEFAULTS = {
  target: { baseBranch: "main", sonarHost: "https://sonarcloud.io", workDir: "state/target", setupCommand: "" },
  tirion: {
    command: "tirion",
    timeoutSeconds: 900,
    limitPatterns: DEFAULT_LIMIT_PATTERNS,
  },
  limits: {
    maxFixesPerNight: 10,
    maxAttemptsPerIssue: 2,
    maxDiffLines: 60,
    maxEffortMinutes: 30,
    budgetUsd: 5,
    budgetTokens: 2000000,
    maxTokensPerAgentCall: 20000,
    maxConsecutiveFailures: 3,
    maxCooldowns: 6,
    cooldownMinutes: 30,
    idlePollMinutes: 20,
    minMinutesBetweenFixes: 0,
  },
  scout: { denyRules: ["python:S1135"], allowRules: [] as string[], skipSecurity: true },
  dryRun: true,
  paths: { stateDb: "state/moonlighter.db", logDir: "runs" },
  heartbeatSeconds: 120,
};

const SECRET_KEY = /(token|api[-_]?key|secret|password|credential)$/i;

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function rejectSecrets(value: unknown, path: string): void {
  if (!isObj(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const here = path ? `${path}.${key}` : key;
    if (SECRET_KEY.test(key)) {
      throw new Error(`Config field "${here}" looks like a secret: secrets must come from the environment, not the config file`);
    }
    rejectSecrets(child, here);
  }
}

function section(raw: Obj, name: string, required = false): Obj {
  const value = raw[name];
  if (value === undefined && !required) return {};
  if (!isObj(value)) throw new Error(`Config field "${name}" must be an object`);
  return value;
}

function field<T>(obj: Obj, path: string, key: string, type: "string" | "number" | "boolean", fallback?: T): T {
  const value = obj[key];
  if (value === undefined) {
    if (fallback === undefined) throw new Error(`Config field "${path}.${key}" is required`);
    return fallback;
  }
  if (typeof value !== type) throw new Error(`Config field "${path}.${key}" must be a ${type}`);
  if (type === "string" && value === "") throw new Error(`Config field "${path}.${key}" must not be empty`);
  return value as T;
}

function positive(obj: Obj, path: string, key: string, fallback: number): number {
  const value = field<number>(obj, path, key, "number", fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Config field "${path}.${key}" must be a positive number`);
  return value;
}

function nonNegative(obj: Obj, path: string, key: string, fallback: number): number {
  const value = field<number>(obj, path, key, "number", fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`Config field "${path}.${key}" must be a number of 0 or more`);
  return value;
}

function stringList(obj: Obj, path: string, key: string, fallback: string[]): string[] {
  const value = obj[key];
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new Error(`Config field "${path}.${key}" must be an array of strings`);
  }
  return value as string[];
}

function parseTarget(raw: Obj): Config["target"] {
  const t = section(raw, "target", true);
  const repoPath = t.repoPath === undefined ? undefined : field<string>(t, "target", "repoPath", "string");
  const setupCommand = t.setupCommand === "" ? "" : field(t, "target", "setupCommand", "string", DEFAULTS.target.setupCommand);
  return {
    ...(repoPath === undefined ? {} : { repoPath }),
    workDir: field(t, "target", "workDir", "string", DEFAULTS.target.workDir),
    githubRepo: field(t, "target", "githubRepo", "string"),
    baseBranch: field(t, "target", "baseBranch", "string", DEFAULTS.target.baseBranch),
    setupCommand,
    testCommand: field(t, "target", "testCommand", "string"),
    sonarProjectKey: field(t, "target", "sonarProjectKey", "string"),
    sonarHost: field(t, "target", "sonarHost", "string", DEFAULTS.target.sonarHost),
  };
}

function parseLimits(raw: Obj): Config["limits"] {
  const l = section(raw, "limits");
  const d = DEFAULTS.limits;
  return {
    maxFixesPerNight: positive(l, "limits", "maxFixesPerNight", d.maxFixesPerNight),
    maxAttemptsPerIssue: positive(l, "limits", "maxAttemptsPerIssue", d.maxAttemptsPerIssue),
    maxDiffLines: positive(l, "limits", "maxDiffLines", d.maxDiffLines),
    maxEffortMinutes: positive(l, "limits", "maxEffortMinutes", d.maxEffortMinutes),
    budgetUsd: positive(l, "limits", "budgetUsd", d.budgetUsd),
    budgetTokens: positive(l, "limits", "budgetTokens", d.budgetTokens),
    maxTokensPerAgentCall: positive(l, "limits", "maxTokensPerAgentCall", d.maxTokensPerAgentCall),
    maxConsecutiveFailures: positive(l, "limits", "maxConsecutiveFailures", d.maxConsecutiveFailures),
    maxCooldowns: positive(l, "limits", "maxCooldowns", d.maxCooldowns),
    cooldownMinutes: positive(l, "limits", "cooldownMinutes", d.cooldownMinutes),
    idlePollMinutes: positive(l, "limits", "idlePollMinutes", d.idlePollMinutes),
    minMinutesBetweenFixes: nonNegative(l, "limits", "minMinutesBetweenFixes", d.minMinutesBetweenFixes),
  };
}

function parseTirion(raw: Obj): Config["tirion"] {
  const t = section(raw, "tirion");
  return {
    command: field(t, "tirion", "command", "string", DEFAULTS.tirion.command),
    timeoutSeconds: positive(t, "tirion", "timeoutSeconds", DEFAULTS.tirion.timeoutSeconds),
    limitPatterns: stringList(t, "tirion", "limitPatterns", DEFAULTS.tirion.limitPatterns),
  };
}

function parseScout(raw: Obj): Config["scout"] {
  const s = section(raw, "scout");
  return {
    denyRules: stringList(s, "scout", "denyRules", DEFAULTS.scout.denyRules),
    allowRules: stringList(s, "scout", "allowRules", DEFAULTS.scout.allowRules),
    skipSecurity: field(s, "scout", "skipSecurity", "boolean", DEFAULTS.scout.skipSecurity),
  };
}

function parseModel(raw: Obj): Config["model"] {
  const m = section(raw, "model", true);
  return { id: field(m, "model", "id", "string") };
}

function parsePaths(raw: Obj): Config["paths"] {
  const p = section(raw, "paths");
  return {
    stateDb: field(p, "paths", "stateDb", "string", DEFAULTS.paths.stateDb),
    logDir: field(p, "paths", "logDir", "string", DEFAULTS.paths.logDir),
  };
}

function requireEnv(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Environment variable ${name} is required (set it in .env or the shell)`);
  return value;
}

function readJson(path: string): Obj {
  if (!existsSync(path)) throw new Error(`Config file not found: ${path} (copy moonlighter.config.example.json)`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Config file ${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (!isObj(parsed)) throw new Error(`Config file ${path} must contain a JSON object`);
  return parsed;
}

export function loadConfig(path = "moonlighter.config.json", env: Env = process.env): Config {
  const raw = readJson(path);
  rejectSecrets(raw, "");
  const config: Config = {
    target: parseTarget(raw),
    limits: parseLimits(raw),
    tirion: parseTirion(raw),
    scout: parseScout(raw),
    model: parseModel(raw),
    dryRun: field(raw, "", "dryRun", "boolean", DEFAULTS.dryRun),
    paths: parsePaths(raw),
    heartbeatSeconds: positive(raw, "", "heartbeatSeconds", DEFAULTS.heartbeatSeconds),
    sonarToken: requireEnv(env, "SONAR_TOKEN"),
    sonarOrganization: requireEnv(env, "SONAR_ORGANIZATION"),
  };
  if (env.GITHUB_TOKEN) config.githubToken = env.GITHUB_TOKEN;
  return config;
}

/** A complete config for `run --simulate`: no file, no secrets, its own state db and log directory. */
export function simulationConfig(): Config {
  const none: Obj = {};
  return {
    target: { workDir: "state/simulate-target", githubRepo: "simulation/none", baseBranch: "main", setupCommand: "", testCommand: "true", sonarProjectKey: "simulation", sonarHost: "https://simulation.invalid" },
    limits: parseLimits(none),
    tirion: parseTirion(none),
    scout: parseScout(none),
    model: { id: "simulation" },
    dryRun: true,
    paths: { stateDb: "state/simulate.db", logDir: "runs/simulate" },
    heartbeatSeconds: 5,
    sonarToken: "",
    sonarOrganization: "",
  };
}

/** The only variables copied into process.env: model providers read them from there, not from our config. */
export const PROVIDER_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_API_KEY",
] as const;

/**
 * Copies provider settings from the merged env (shell + .env) into the real process env when not already set.
 * SONAR_TOKEN and GITHUB_TOKEN are deliberately left out so child processes never see them.
 */
export function exportProviderEnv(merged: Env, target: Env = process.env): void {
  for (const key of PROVIDER_ENV_KEYS) {
    const value = merged[key];
    if (value !== undefined && target[key] === undefined) target[key] = value;
  }
}

function parseEnvLine(line: string): [string, string] | null {
  const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
  if (!match || line.trim().startsWith("#")) return null;
  let value = match[2] as string;
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (quoted) value = quoted[2] as string;
  return [match[1] as string, value];
}

/** Returns a copy of env extended with KEY=VALUE pairs from the file; existing variables win. */
export function loadDotEnv(path = ".env", env: Env = process.env): Env {
  const merged: Env = { ...env };
  if (!existsSync(path)) return merged;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const pair = parseEnvLine(line);
    if (pair && merged[pair[0]] === undefined) merged[pair[0]] = pair[1];
  }
  return merged;
}
