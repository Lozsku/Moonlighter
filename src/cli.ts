import { parseArgs } from "node:util";
import { runCommand, runFlags } from "./cli-run.js";
import { scoutCommand } from "./cli-scout.js";
import { loadConfig, loadDotEnv } from "./config.js";

const USAGE = `Usage: moonlighter <command> [--config <file>]

Commands:
  scout    fetch SonarQube issues, rank them and fill the job queue
  run      scout, then fix, verify and open PRs for the queue
           [--max-fixes N] [--dry-run | --no-dry-run] [--until HH:MM]
`;

export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: "string", default: "moonlighter.config.json" },
      "max-fixes": { type: "string" },
      "dry-run": { type: "boolean" },
      "no-dry-run": { type: "boolean" },
      until: { type: "string" },
    },
  });
  const command = positionals[0];
  if (command !== "scout" && command !== "run") {
    process.stderr.write(USAGE);
    return 2;
  }
  const config = loadConfig(values.config, loadDotEnv(".env", env));
  console.log(command === "scout" ? await scoutCommand(config) : await runCommand(config, runFlags(values)));
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
