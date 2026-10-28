import { profilePathsFromElectron } from "../infrastructure/profile-paths";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";

type TimingEntry = {
  phase: string;
  sessionId?: string | undefined;
  runId?: string;
  traceId?: string;
  elapsedMs?: number | undefined;
  detail?: string;
};

/** Diagnostic timeline shared by native and renderer run startup. Never record prompts or paths. */
export function recordRunStartTiming(entry: TimingEntry): void {
  if (!app?.getPath) return;
  const line =
    JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n";
  void appendFile(
    join(
      profilePathsFromElectron(app.getPath("userData")).logs,
      "run-start-timing.jsonl",
    ),
    line,
  ).catch((error) => console.warn("[Run start timing]", error));
}
