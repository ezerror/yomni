import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileCommand, stat } from "./files";
import { MAX_EDIT_BYTES } from "./preview-formats";

export interface OfficeRevision {
  id: string;
  time: number;
}
export interface OfficeDocument {
  content: string;
  version: string;
  stamp: string;
  history: OfficeRevision[];
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const revisionPattern = /^(\d+)-([a-f0-9]{64})-([a-f0-9-]{36})$/;

/** Only private version data is accessed directly. User files always go through host transactions. */
export async function documentVersion(
  storagePath: string,
  project: string,
  target: string,
  input: Record<string, unknown>,
): Promise<OfficeDocument> {
  if (!/\.(docx|pptx|xlsx)$/i.test(target))
    throw new Error("Unsupported document");
  const dir = join(
    storagePath,
    "document-versions",
    hash(JSON.stringify([project, target])),
  );
  const snapshot = () =>
    fileCommand("yomni.fs.read", {
      operation: "snapshot",
      path: target,
      maxBytes: MAX_EDIT_BYTES,
    }) as Promise<{ version: string; content: string }>;
  let current = await snapshot();
  if (!current) throw new Error("Document unavailable");
  await mkdir(dir, { recursive: true });
  const ids = (await readdir(dir))
    .filter((id) => revisionPattern.test(id))
    .sort()
    .reverse();
  const remember = async (content: string) => {
    const digest = hash(content);
    if (ids[0]?.split("-")[1] === digest) return;
    const id = Date.now() + "-" + digest + "-" + randomUUID();
    await writeFile(join(dir, id), Buffer.from(content, "base64"), {
      flag: "wx",
    });
    ids.unshift(id);
  };
  const previous = async () => {
    const id = String(input.revision);
    if (!ids.includes(id)) throw new Error("Version unavailable");
    const value = (await readFile(join(dir, id))).toString("base64");
    if (hash(value) !== id.split("-")[1]) throw new Error("Version incomplete");
    return value;
  };
  if (input.action === "save" || input.action === "restore") {
    if (input.version !== current.version) throw new Error("Document changed");
    const content =
      input.action === "restore" ? await previous() : input.content;
    if (
      typeof content !== "string" ||
      !content.startsWith("UEsD") ||
      Buffer.byteLength(content, "base64") > MAX_EDIT_BYTES
    )
      throw new Error("Invalid document");
    await remember(current.content);
    await fileCommand("yomni.fs.write", {
      operation: "commit",
      path: target,
      changes: [{ path: target, content, expectedVersion: current.version }],
    });
    current = await snapshot();
  }
  const info = await stat(target);
  const stamp = info.mtimeMs + ":" + info.size;
  const digest = hash(current.content);
  const history = ids
    .slice(0, 12)
    .filter((id) => id.split("-")[1] !== digest)
    .map((id) => ({ id, time: Number(id.split("-")[0]) }));
  for (const id of ids.slice(12)) await unlink(join(dir, id)).catch(() => {});
  return {
    version: current.version,
    stamp,
    history,
    content: input.action === "preview" ? await previous() : current.content,
  };
}
