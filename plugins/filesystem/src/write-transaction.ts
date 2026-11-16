import type { ToolContext } from "@yomni/plugin-sdk/agent";
import { snapshot } from "./file-snapshot";
import { encodeText, type TextEncoding } from "./codec";
import { writeTarget } from "./write-path";
import { fileCommand } from "./files";
export interface FileChange {
  path: string;
  target: string;
  before: Awaited<ReturnType<typeof snapshot>>;
  after: string;
  encoding: TextEncoding;
}
export async function verifyChanges(root: string, changes: FileChange[]) {
  for (const change of changes) {
    if ((await writeTarget(root, change.path)).target !== change.target)
      throw new Error("Path changed since preview");
    const current = await snapshot(change.target, change.encoding);
    if (current?.version !== change.before?.version)
      throw new Error("File changed since preview; generate a new preview");
  }
}
export async function applyChanges(
  root: string,
  changes: FileChange[],
  context: ToolContext,
  observed = changes,
) {
  await verifyChanges(root, observed);
  context.signal.throwIfAborted();
  return fileCommand("yomni.fs.write", {
    operation: "commit",
    path: changes[0]!.target,
    changes: changes.map((change) => ({
      path: change.target,
      expectedVersion: change.before?.version ?? null,
      content: encodeText(change.after, change.encoding).toString("base64"),
    })),
    observed: observed.map((change) => ({
      path: change.target,
      expectedVersion: change.before?.version ?? null,
    })),
  });
}
