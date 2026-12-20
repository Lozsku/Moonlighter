import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertSafeBranch, branchName, commitAll, diffStat, diffText, ensureClone, prepareBranch, pushBranch } from "../../src/git/repo.js";
import { git, useOrigin } from "./helpers.js";

const o = useOrigin();
const cfg = (setupCommand = "") => ({
  target: { workDir: o.workDir, githubRepo: "x/y", setupCommand } as never,
});

describe("branchName / assertSafeBranch", () => {
  it("is deterministic and uses safe characters", () => {
    const job = { rule: "python:S1481", issueKey: "AZabc 123/456" };
    expect(branchName(job)).toMatch(/^moonlighter\/python-s1481-[0-9a-f]{10}$/);
    expect(branchName(job)).toBe(branchName(job));
    expect(() => assertSafeBranch(branchName(job), "main")).not.toThrow();
  });

  it("differs for keys that share the first 8 characters and the rule", () => {
    const a = branchName({ rule: "python:S1172", issueKey: "AZabcdef-one" });
    const b = branchName({ rule: "python:S1172", issueKey: "AZabcdef-two" });
    expect(a).not.toBe(b);
    expect(() => assertSafeBranch(a, "main")).not.toThrow();
  });

  it("rejects the base branch and foreign names", () => {
    expect(() => assertSafeBranch("main", "main")).toThrow("Refusing");
    expect(() => assertSafeBranch("feature/x", "main")).toThrow("Refusing");
    expect(() => assertSafeBranch("moonlighter/x", "main")).not.toThrow();
    expect(() => assertSafeBranch("moonlighter/x", "moonlighter/x")).toThrow("Refusing");
  });
});

describe("ensureClone", () => {
  it("clones once, runs setupCommand once, and is idempotent", async () => {
    await ensureClone(cfg("echo ran >> setup.log"), { cloneUrl: o.bare });
    expect(readFileSync(join(o.workDir, "a.py"), "utf8")).toContain("import os");
    await ensureClone(cfg("echo ran >> setup.log"), { cloneUrl: o.bare });
    expect(readFileSync(join(o.workDir, "setup.log"), "utf8")).toBe("ran\n");
  });
});

describe("branch workflow", () => {
  const setup = async () => {
    await ensureClone(cfg(), { cloneUrl: o.bare });
    await prepareBranch(o.workDir, "moonlighter/t", "main");
  };

  it("prepareBranch discards a half-made edit and is repeatable", async () => {
    await setup();
    writeFileSync(join(o.workDir, "a.py"), "broken\n");
    writeFileSync(join(o.workDir, "junk.txt"), "x");
    await prepareBranch(o.workDir, "moonlighter/t", "main");
    const head = git(o.workDir, "rev-parse", "HEAD");
    expect(readFileSync(join(o.workDir, "a.py"), "utf8")).toBe("import os\nprint(1)\n");
    expect(existsSync(join(o.workDir, "junk.txt"))).toBe(false);
    await prepareBranch(o.workDir, "moonlighter/t", "main");
    expect(git(o.workDir, "rev-parse", "HEAD")).toBe(head);
    await expect(prepareBranch(o.workDir, "main", "main")).rejects.toThrow("Refusing");
  });

  it("keeps .venv when cleaning", async () => {
    await setup();
    mkdirSync(join(o.workDir, ".venv"));
    writeFileSync(join(o.workDir, ".venv", "k"), "keep");
    await prepareBranch(o.workDir, "moonlighter/t", "main");
    expect(existsSync(join(o.workDir, ".venv"))).toBe(true);
  });

  it("diffStat counts lines (including new files), commitAll commits once, never .venv", async () => {
    await setup();
    expect(await commitAll(o.workDir, "nothing")).toBeNull();
    writeFileSync(join(o.workDir, "a.py"), "print(1)\n");
    writeFileSync(join(o.workDir, "new.py"), "a\nb\n");
    mkdirSync(join(o.workDir, ".venv"));
    writeFileSync(join(o.workDir, ".venv", "e"), "env");
    const stat = await diffStat(o.workDir, "origin/main");
    expect(stat.files.sort()).toEqual(["a.py", "new.py"]);
    expect(stat.linesChanged).toBe(1 + 2);
    const sha = await commitAll(o.workDir, "msg");
    expect(sha).toBe(git(o.workDir, "rev-parse", "HEAD").trim());
    expect(git(o.workDir, "ls-files")).not.toContain(".venv");
    expect(git(o.workDir, "log", "-1", "--format=%an")).toContain("Moonlighter");
    expect(await commitAll(o.workDir, "again")).toBeNull();
    expect(await diffText(o.workDir, "origin/main", 10000)).toContain("-import os");
    expect(await diffText(o.workDir, "origin/main", 5)).toContain("[diff truncated]");
  });

  it("works when the target gitignores .venv and a .venv folder exists", async () => {
    const seed = join(o.root, "seed2");
    git(o.root, "clone", "-q", o.bare, seed);
    writeFileSync(join(seed, ".gitignore"), ".venv/\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-q", "-m", "ignore venv");
    git(seed, "push", "-q", "origin", "main");
    await ensureClone(cfg(), { cloneUrl: o.bare });
    await ensureClone(cfg(), { cloneUrl: o.bare });
    const exclude = readFileSync(join(o.workDir, ".git", "info", "exclude"), "utf8");
    expect(exclude.split("\n").filter((l) => l === ".venv/")).toHaveLength(1);
    mkdirSync(join(o.workDir, ".venv"));
    writeFileSync(join(o.workDir, ".venv", "f.txt"), "keep");
    await prepareBranch(o.workDir, "moonlighter/t", "main");
    writeFileSync(join(o.workDir, "a.py"), "print(1)\n");
    expect((await diffStat(o.workDir, "origin/main")).files).toEqual(["a.py"]);
    await commitAll(o.workDir, "msg");
    expect(git(o.workDir, "ls-files")).not.toContain(".venv");
    expect(existsSync(join(o.workDir, ".venv", "f.txt"))).toBe(true);
  });

  it("adds the exclude to an existing clone", async () => {
    git(o.root, "clone", "-q", o.bare, o.workDir);
    await ensureClone(cfg(), { cloneUrl: o.bare });
    expect(readFileSync(join(o.workDir, ".git", "info", "exclude"), "utf8")).toContain(".venv/");
  });

  it("pushBranch pushes a moonlighter branch and refuses main", async () => {
    await setup();
    writeFileSync(join(o.workDir, "a.py"), "print(1)\n");
    await commitAll(o.workDir, "msg");
    await pushBranch(o.workDir, "moonlighter/t", "main");
    expect(git(o.bare, "branch", "--list", "moonlighter/t")).toContain("moonlighter/t");
    await expect(pushBranch(o.workDir, "main", "main")).rejects.toThrow("Refusing");
  });
});
