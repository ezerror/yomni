/** Optional deadlines belong to the operation; the substrate has no default deadline. */
export function scheduleDeadline(
  timeoutMs: number | undefined,
  expire: () => void,
): () => void {
  if (!timeoutMs) return () => {};
  const deadline = Date.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout>;
  const tick = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) expire();
    else timer = setTimeout(tick, Math.min(remaining, 2_147_483_647));
  };
  tick();
  return () => clearTimeout(timer);
}
