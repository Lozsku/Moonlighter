import { parseArgs } from "node:util";
import { scoutCommand } from "./cli-scout.js";
import { loadConfig, loadDotEnv } from "./config.js";

const USAGE = `Usage: moonlighter <command> [--config <file>]

Commands:
  scout    fetch SonarQube issues, rank them and fill the job queue
`;

export async function main(argv: string[], env: Record<string, string | undefined> = process.env): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { config: { type: "string", default: "moonlighter.config.json" } },
  });
  if (positionals[0] !== "scout") {
    process.stderr.write(USAGE);
    return 2;
  }
  const config = loadConfig(values.config, loadDotEnv(".env", env));
  console.log(await scoutCommand(config));
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
