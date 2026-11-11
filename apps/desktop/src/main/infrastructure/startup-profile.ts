/** Internal opt-in timing only; never log paths, inputs or error payloads. */
export async function profileStartup<T>(
  phase: string,
  operation: () => T | Promise<T>,
  details: { pluginId?: string; files?: number } = {},
): Promise<T> {
  if (
    (process.env.YOMNI_STARTUP_PROFILE ?? process.env.PAL_STARTUP_PROFILE) !==
    "1"
  )
    return operation();
  const startedMs = Math.round(process.uptime() * 1000);
  const started = performance.now();
  let status = "failed";
  try {
    const result = await operation();
    status = "ok";
    return result;
  } finally {
    console.info(
      "[pal.startup.detail]",
      JSON.stringify({
        phase,
        ...details,
        startedMs,
        elapsedMs: Math.round((performance.now() - started) * 10) / 10,
        status,
      }),
    );
  }
}
