import { createHash } from "node:crypto";
import { join } from "node:path";

export const scopeDigest = (projectId: string | undefined, sessionId: string) =>
  createHash("sha256")
    .update(JSON.stringify([projectId, sessionId]))
    .digest("hex");

/** UUIDs remain readable; arbitrary identifiers cannot become paths or device names. */
export function directoryId(id: string) {
  if (
    /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) &&
    !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)
  )
    return id;
  return createHash("sha256").update(id).digest("hex");
}

export function visualizationSourceDirectory(
  writablePath: string,
  runId: string,
) {
  if (!runId) throw new Error("Run required");
  return join(writablePath, directoryId(runId));
}
