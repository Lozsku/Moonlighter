import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportProviderEnv, loadConfig, loadDotEnv } from "../../src/config.js";

const minimal = {
  target: { repoPath: "../t", githubRepo: "o/t", sonarProjectKey: "o_t", testCommand: "pytest -q" },
  model: { id: "google:g" },
};
const env = { SONAR_TOKEN: "t", SONAR_ORGANIZATION: "org" };

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "moonlighter-cfg-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(obj: unknown, name = "c.json"): string {
  const p = join(dir, name);
  writeFileSync(p, typeof obj === "string" ? obj : JSON.stringify(obj));
  return p;
}
const load = (obj: unknown, e: Record<string, string | undefined> = env) => loadConfig(write(obj), e);

describe("loadConfig", () => {
  it("merges defaults", () => {
    const c = load(minimal);
    expect(c.target.baseBranch).toBe("main");
    expect(c.target.sonarHost).toBe("https://sonarcloud.io");
    expect(c.limits).toEqual({ maxFixesPerNight: 10, maxAttemptsPerIssue: 2, maxDiffLines: 60, maxEffortMinutes: 30, budgetUsd: 5, budgetTokens: 2000000, maxTokensPerAgentCall: 20000, maxConsecutiveFailures: 3, maxCooldowns: 6, cooldownMinutes: 30, idlePollMinutes: 20, minMinutesBetweenFixes: 0 });
    expect(c.target).toMatchObject({ workDir: "state/target", setupCommand: "", testCommand: "pytest -q" });
    expect(c.tirion).toMatchObject({ command: "tirion", timeoutSeconds: 900 });
    expect(c.tirion.limitPatterns).toContain("usage limit");
    expect(c.model).toEqual({ id: "google:g" });
    expect(c.scout).toEqual({ denyRules: ["python:S1135"], allowRules: [], skipSecurity: true });
    expect(c.dryRun).toBe(true);
    expect(c.paths).toEqual({ stateDb: "state/moonlighter.db", logDir: "runs" });
    expect(c.heartbeatSeconds).toBe(120);
    expect(c.sonarToken).toBe("t");
    expect(c.sonarOrganization).toBe("org");
    expect(c.githubToken).toBeUndefined();
  });

  it("applies overrides and the optional github token", () => {
    const c = load({ ...minimal, dryRun: false, limits: { budgetUsd: 1 }, scout: { allowRules: ["a:1"] }, paths: { logDir: "l" } }, { ...env, GITHUB_TOKEN: "g" });
    expect(c.dryRun).toBe(false);
    expect(c.limits.budgetUsd).toBe(1);
    expect(c.scout.allowRules).toEqual(["a:1"]);
    expect(c.paths.logDir).toBe("l");
    expect(c.githubToken).toBe("g");
  });

  it("allows an empty setupCommand and a missing repoPath", () => {
    const { repoPath: _unused, ...target } = minimal.target;
    const c = load({ ...minimal, target: { ...target, setupCommand: "" } });
    expect(c.target.setupCommand).toBe("");
    expect(c.target.repoPath).toBeUndefined();
  });

  it("loads the shipped example", () => {
    expect(loadConfig("moonlighter.config.example.json", env).target.githubRepo).toBe("Lozsku/moonlighter-demo-target");
  });

  it("requires env secrets with clear messages", () => {
    expect(() => load(minimal, { SONAR_ORGANIZATION: "o" })).toThrow("SONAR_TOKEN");
    expect(() => load(minimal, { SONAR_TOKEN: "t" })).toThrow("SONAR_ORGANIZATION");
  });

  it("rejects secrets in JSON", () => {
    expect(() => load({ ...minimal, sonarToken: "x" })).toThrow('"sonarToken"');
    expect(() => load({ ...minimal, model: { ...minimal.model, apiKey: "x" } })).toThrow('"model.apiKey"');
  });

  it.each([
    [{ ...minimal, target: undefined }, "target"],
    [{ ...minimal, target: { ...minimal.target, repoPath: 3 } }, "target.repoPath"],
    [{ ...minimal, target: { sonarProjectKey: "b", testCommand: "t" } }, "target.githubRepo"],
    [{ ...minimal, target: { ...minimal.target, repoPath: "" } }, "must not be empty"],
    [{ ...minimal, model: { name: "x" } }, "model.id"],
    [{ ...minimal, target: { ...minimal.target, testCommand: undefined } }, "target.testCommand"],
    [{ ...minimal, tirion: { timeoutSeconds: 0 } }, "tirion.timeoutSeconds"],
    [{ ...minimal, model: undefined }, "model"],
    [{ ...minimal, limits: { maxDiffLines: -1 } }, "limits.maxDiffLines"],
    [{ ...minimal, limits: 5 }, "limits"],
    [{ ...minimal, dryRun: "yes" }, "dryRun"],
    [{ ...minimal, scout: { denyRules: "x" } }, "scout.denyRules"],
    [{ ...minimal, heartbeatSeconds: 0 }, "heartbeatSeconds"],
  ])("names the bad field (%#)", (cfg, text) => {
    expect(() => load(cfg)).toThrow(text);
  });

  it("reports missing, invalid and non-object files", () => {
    expect(() => loadConfig(join(dir, "nope.json"), env)).toThrow("not found");
    expect(() => loadConfig(write("{bad"), env)).toThrow("not valid JSON");
    expect(() => loadConfig(write("[]"), env)).toThrow("JSON object");
  });
});

describe("loadDotEnv", () => {
  it("parses lines without overriding existing variables", () => {
    const p = write("# c\n\nA=1\nB=\"two words\"\nC='x'\nexport D=4\nSONAR_TOKEN=file\nnonsense\n  # E=5\n", ".env");
    const out = loadDotEnv(p, { SONAR_TOKEN: "shell" });
    expect(out).toEqual({ A: "1", B: "two words", C: "x", D: "4", SONAR_TOKEN: "shell" });
  });

  it("returns a copy when the file is missing", () => {
    const src = { X: "1" };
    const out = loadDotEnv(join(dir, "none"), src);
    expect(out).toEqual(src);
    expect(out).not.toBe(src);
  });
});

describe("exportProviderEnv", () => {
  const merged = {
    GEMINI_API_KEY: "g",
    GOOGLE_API_KEY: "go",
    OPENAI_API_KEY: "o",
    ANTHROPIC_API_KEY: "a",
    OLLAMA_BASE_URL: "http://localhost:11434",
    OLLAMA_API_KEY: "ol",
    SONAR_TOKEN: "secret-sonar",
    GITHUB_TOKEN: "secret-gh",
    OTHER: "x",
  };

  it("copies only model-provider variables", () => {
    const target: Record<string, string | undefined> = {};
    exportProviderEnv(merged, target);
    expect(target).toEqual({
      GEMINI_API_KEY: "g",
      GOOGLE_API_KEY: "go",
      OPENAI_API_KEY: "o",
      ANTHROPIC_API_KEY: "a",
      OLLAMA_BASE_URL: "http://localhost:11434",
      OLLAMA_API_KEY: "ol",
    });
  });

  it("never overrides what is already set, and skips missing keys", () => {
    const target: Record<string, string | undefined> = { GEMINI_API_KEY: "shell" };
    exportProviderEnv({ GEMINI_API_KEY: "file", OPENAI_API_KEY: undefined }, target);
    expect(target).toEqual({ GEMINI_API_KEY: "shell" });
  });
});
