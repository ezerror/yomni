import type { PluginSlotRequest } from "@yomni/contracts";

export const slotReadBatchLimit = 64;

export function slotBatchKind(request: PluginSlotRequest) {
  // Limit the fast path only. Deeper requests use the existing single-call route.
  for (let depth = 0; request?.operation === "nested"; depth++) {
    if (depth >= 32) return;
    request = request.request;
  }
  // Only dispatch is shared. Mounts still get independent handles and
  // lifetime checks, and must be flushed before an update or disposal.
  if (
    request?.operation === "snapshot" ||
    request?.operation === "mount" ||
    request?.operation === "module"
  ) return "read";
  if (request?.operation !== "service") return;
  const read = request.request;
  if (read?.operation === "next") return "pull";
  if (read?.operation === "open" && read.kind === "subscription") return "read";
}
