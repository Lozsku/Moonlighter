import { writeReport } from "./agents/reporter.js";
import type { WriteReportOptions } from "./agents/reporter.js";
import type { Config } from "./config.js";
import { SonarClient } from "./sonar/client.js";
import { openDb } from "./state/db.js";
import { getRun, latestRun } from "./state/runs.js";

export const REPORT_FILE = "MORNING_REPORT.md";

export interface ReportFlags {
  run?: string;
  refreshGate?: boolean;
}

export interface ReportDeps {
  client?: WriteReportOptions["client"];
  providers?: WriteReportOptions["providers"];
  outPath?: string;
}

/** Regenerates the report for the latest (or a given) run from SQLite and the log. No Sonar call unless asked. */
export async function reportCommand(config: Config, flags: ReportFlags = {}, deps: ReportDeps = {}): Promise<string> {
  const db = openDb(config.paths.stateDb);
  try {
    const run = flags.run ? getRun(db, flags.run) : latestRun(db);
    if (!run) throw new Error(flags.run ? `Run not found: ${flags.run}` : "No runs recorded yet: nothing to report");
    const client =
      deps.client ??
      (flags.refreshGate
        ? new SonarClient({ host: config.target.sonarHost, token: config.sonarToken, organization: config.sonarOrganization })
        : undefined);
    const outPath = deps.outPath ?? REPORT_FILE;
    await writeReport({
      db,
      runId: run.id,
      logPath: `${config.paths.logDir}/${run.id}.jsonl`,
      outPath,
      cfg: config,
      ...(client ? { client } : {}),
      ...(deps.providers ? { providers: deps.providers } : {}),
    });
    return `Wrote ${outPath} for ${run.id}`;
  } finally {
    db.close();
  }
}
