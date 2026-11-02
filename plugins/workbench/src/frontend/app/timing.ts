/** Renderer diagnostics remain local to the workbench's performance timeline. */
export async function recordWorkbenchTiming(detail: {
  phase: string;
  traceId: string;
  sessionId?: string;
  elapsedMs?: number;
}): Promise<void> {
  performance.mark(detail.phase, { detail });
}
