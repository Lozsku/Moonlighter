#!/usr/bin/env node
// A stand-in for the Tirion CLI: reads the task from stdin, edits the file it names, prints result JSON.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const cd = args[args.indexOf("--cd") + 1];
let task = "";
for await (const chunk of process.stdin) task += chunk;

const mode = process.env.FAKE_MODE ?? "ok";
const file = /^File: (.+?)(?::\d+)?$/m.exec(task)?.[1];
if (mode === "ok" && file) appendFileSync(join(cd, file), "# fixed by fake tirion\n");
if (process.env.FAKE_SEEN_FILE) {
  writeFileSync(process.env.FAKE_SEEN_FILE, JSON.stringify({ secret: process.env.FAKE_SECRET ?? "absent", user: process.env.USER ?? "absent", logname: process.env.LOGNAME ?? "absent", args, task }));
}
const seen = { secret: process.env.FAKE_SECRET ?? "absent", cwd: process.cwd() };
const failed = mode === "fail" || mode === "limit";
const errorText = mode === "limit" ? "Usage limit reached. Your limit resets at 3:40 PM" : "provider exploded";
console.log("noise before the json");
console.log(JSON.stringify({
  session_id: "sess-1",
  outcome: { status: failed ? "failed" : "completed" },
  exit_code: failed ? 1 : 0,
  final_text: mode === "nochange" ? "nothing to do" : `done ${JSON.stringify(seen)}`,
  error: failed ? errorText : null,
  usage: { turn: { input_tokens: 100, output_tokens: 50, estimated_usd_micros: 2500 } },
}));
process.exit(mode === "exit75" ? 75 : failed ? 1 : 0);
