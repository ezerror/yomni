import type { PluginSlotRequest } from "@yomni/contracts";

export const slotReadBatchLimit = 64;

export function isBatchableSlotRequest(request: PluginSlotRequest) {
  // Limit the fast path only. Deeper requests use the existing single-call route.
  for (let depth = 0; request?.operation === "nested"; depth++) {
    if (depth >= 32) return false;
    request = request.request;
  }
  // Only dispatch is shared. Mounts still get independent handles and
  // lifetime checks, and must be flushed before an update or disposal.
  if (request?.operation === "snapshot" || request?.operation === "mount" ||
      request?.operation === "module") return true;
  if (request?.operation !== "service") return false;
  const read = request.request;
  return (
    read?.operation === "next" ||
    (read?.operation === "open" && read.kind === "subscription")
  );
}
