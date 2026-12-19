import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

export interface Origin {
  root: string;
  bare: string;
  workDir: string;
}

/** A bare "origin" with one commit (a.py) on main, plus the path where the work clone will live. */
export function useOrigin(): Origin {
  const o = {} as Origin;
  beforeEach(() => {
    o.root = mkdtempSync(join(tmpdir(), "moonlighter-git-"));
    o.bare = join(o.root, "origin.git");
    o.workDir = join(o.root, "work");
    const seed = join(o.root, "seed");
    execFileSync("git", ["init", "-q", "-b", "main", seed]);
    writeFileSync(join(seed, "a.py"), "import os\nprint(1)\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-q", "-m", "init");
    execFileSync("git", ["clone", "-q", "--bare", seed, o.bare]);
  });
  afterEach(() => rmSync(o.root, { recursive: true, force: true }));
  return o;
}
