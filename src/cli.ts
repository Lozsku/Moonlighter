import { parseArgs } from "node:util";
import { reportCommand } from "./cli-report.js";
import { runCommand, runFlags, simulateCommand } from "./cli-run.js";
import { scoutCommand } from "./cli-scout.js";
import { exportProviderEnv, loadConfig, loadDotEnv } from "./config.js";
import type { Config } from "./config.js";

const USAGE = `Usage: moonlighter <command> [--config <file>]

Commands:
  scout    fetch SonarQube issues, rank them and fill the job queue
  run      scout, then fix, verify and open PRs for the queue
           [--max-fixes N] [--dry-run | --no-dry-run] [--until HH:MM]
           [--simulate [--step-ms N]]  fake steps, own state (state/simulate.db), no credentials
  report   rewrite MORNING_REPORT.md from saved state
           [--run <id>] [--refresh-gate]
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
      simulate: { type: "boolean" },
      "step-ms": { type: "string" },
      run: { type: "string" },
      "refresh-gate": { type: "boolean" },
    },
  });
  const command = positionals[0];
  if (command !== "scout" && command !== "run" && command !== "report") {
    process.stderr.write(USAGE);
    return 2;
  }
  if (command === "run" && values.simulate === true) {
    console.log(await simulateCommand(runFlags(values as Parameters<typeof runFlags>[0])));
    return 0;
  }
  const merged = loadDotEnv(".env", env);
  exportProviderEnv(merged, env);
  const config = loadConfig(values.config, merged);
  console.log(await dispatch(command, config, values));
  return 0;
}

type Values = ReturnType<typeof parseArgs>["values"];

function dispatch(command: "scout" | "run" | "report", config: Config, values: Values): Promise<string> {
  if (command === "scout") return scoutCommand(config);
  if (command === "report") {
    return reportCommand(config, {
      ...(typeof values.run === "string" ? { run: values.run } : {}),
      ...(values["refresh-gate"] === true ? { refreshGate: true } : {}),
    });
  }
  return runCommand(config, runFlags(values as Parameters<typeof runFlags>[0]));
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
