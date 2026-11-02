/** Owner diagnostics contain no prompts, content or filesystem paths. */
export function recordRunStartTiming(entry: {
  phase: string;
  sessionId?: string | undefined;
  runId?: string;
  traceId?: string;
  elapsedMs?: number | undefined;
  detail?: string;
}): void {
  console.debug("[Runs timing]", { at: new Date().toISOString(), ...entry });
}
