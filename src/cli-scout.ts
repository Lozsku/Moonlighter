import type { Config } from "./config.js";
import { runScout } from "./agents/scout.js";
import type { ScoutSummary } from "./agents/scout.js";
import { SonarClient } from "./sonar/client.js";
import { listJobs } from "./state/queue.js";
import type { Job } from "./state/types.js";
import { bootSession, endSession } from "./runner/session.js";

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const where = (job: Job): string => `${job.file}${job.line === null ? "" : `:${job.line}`}`;

export function formatQueued(jobs: Job[]): string[] {
  const rows = jobs.map((j) => `${String(j.rank).padStart(5)}  ${j.rule}  ${where(j)}  ${clip(j.message, 70)}`);
  return ["Queued (rank, rule, location, message):", ...(rows.length ? rows : ["  (none)"])];
}

export function formatSkipped(jobs: Job[]): string[] {
  const rows = jobs.map((j) => `  ${j.rule}  ${where(j)}  -> ${j.lastReason ?? ""}`);
  return ["Skipped:", ...(rows.length ? rows : ["  (none)"])];
}

export function formatScoutReport(summary: ScoutSummary, jobs: Job[]): string {
  const queued = jobs.filter((j) => j.status === "queued").sort((a, b) => b.rank - a.rank);
  const skipped = jobs.filter((j) => j.status === "skipped");
  const head = `Scout: ${summary.found} issues, ${summary.enqueued} queued, ${summary.skipped} skipped, ${summary.hotspots} hotspots, gate ${summary.gate}`;
  return [head, ...formatQueued(queued), ...formatSkipped(skipped)].join("\n");
}

export async function scoutCommand(config: Config): Promise<string> {
  const session = bootSession({ dbPath: config.paths.stateDb, logDir: config.paths.logDir });
  try {
    const client = new SonarClient({
      host: config.target.sonarHost,
      token: config.sonarToken,
      organization: config.sonarOrganization,
    });
    const summary = await runScout({ client, db: session.db, runId: session.run.id, log: session.log, config });
    const report = formatScoutReport(summary, listJobs(session.db));
    endSession(session, "finished", null);
    return report;
  } catch (err) {
    endSession(session, "stopped", err instanceof Error ? err.message : String(err));
    throw err;
  }
}
