import { createDirectorySkillResources } from "@yomni/plugin-sdk/skill-source";
import { createHash } from "node:crypto";
import {
  open,
  realpath,
  readdir,
  lstat,
  stat,
} from "@yomni/plugin-sdk/workspace-fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import { parse } from "yaml";
import type {
  SkillMetadata,
  SkillResourcePage,
  SkillResourceTree,
  SkillValidationReference,
} from "@yomni/contracts/skills";

export interface LocalSkill {
  readonly metadata: SkillMetadata;
  readonly revision: string;
  readonly root: string;
  readonly file: string;
  readonly validation?: SkillValidationReference;
}
export const missing = (error: unknown) =>
  !!error &&
  typeof error === "object" &&
  "code" in error &&
  error.code === "ENOENT";
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export function invocation(value: string): string {
  const id = value.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  if (
    !id ||
    id.length > 500 ||
    id.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Choose a skill with a valid relative invocation name");
  return id;
}
export async function readDocument(file: string): Promise<string> {
  const handle = await open(file, "r");
  try {
    const data = Buffer.alloc(20001);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead > 20000) throw new Error("Skill document exceeds 20 KB");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      data.subarray(0, bytesRead),
    );
  } finally {
    await handle.close();
  }
}
function document(text: string, fallback: string) {
  let data: Record<string, unknown> = {},
    body = text.replace(/^\uFEFF/, "");
  if (/^---\r?\n/.test(body)) {
    const end = /^---\s*$/m.exec(body.slice(body.indexOf("\n") + 1));
    if (!end) throw new Error("Close the skill YAML front matter with ---");
    const start = body.indexOf("\n") + 1;
    const parsed: unknown = parse(body.slice(start, start + end.index), {
      maxAliasCount: 0,
    });
    if (parsed && (typeof parsed !== "object" || Array.isArray(parsed)))
      throw new Error("Skill front matter must be a mapping");
    data = (parsed ?? {}) as Record<string, unknown>;
    body = body.slice(start + end.index + end[0].length).replace(/^\r?\n/, "");
  }
  // Some imported documents repeat the front matter; keep the instruction body only.
  body = body.replace(/^\s*---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const name = typeof data.name === "string" ? data.name.trim() : fallback;
  const description =
    typeof data.description === "string" ? data.description.trim() : name;
  if (!name || name.length > 120 || !description || description.length > 1500)
    throw new Error(
      "Use a skill name up to 120 and description up to 1500 characters",
    );
  const raw = data["allowed-tools"];
  const allowedTools =
    typeof raw === "string"
      ? raw
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      : raw;
  if (
    allowedTools !== undefined &&
    (!Array.isArray(allowedTools) ||
      allowedTools.length > 100 ||
      allowedTools.some((v) => typeof v !== "string" || !v || v.length > 200))
  )
    throw new Error("Skill allowed-tools must be a list of tool names");
  const rawValidation = data["source-validation"];
  let validation: SkillValidationReference | undefined;
  if (rawValidation !== undefined) {
    if (
      !rawValidation ||
      typeof rawValidation !== "object" ||
      Array.isArray(rawValidation)
    )
      throw new Error(
        "Skill source-validation must reference an enabled validator provider",
      );
    const value = rawValidation as Record<string, unknown>,
      provider = typeof (value.provider ?? value.pluginId) === "string"
        ? String(value.provider ?? value.pluginId).replace(/^pal\./, "yomni.")
        : value.provider ?? value.pluginId;
    if (typeof value.service === "string") value.service = value.service.replace(/^pal\./, "yomni.");
    if (
      typeof provider !== "string" ||
      !provider ||
      provider.length > 200 ||
      typeof value.reference !== "string" ||
      !value.reference ||
      value.reference.length > 2000 ||
      (value.service !== undefined &&
        (typeof value.service !== "string" ||
          !value.service.startsWith(`${provider}.`)))
    )
      throw new Error("Choose a valid skill validator provider and reference");
    validation = {
      provider,
      reference: value.reference,
      ...(typeof value.service === "string" ? { service: value.service } : {}),
    };
  }
  return {
    name,
    description,
    ...(allowedTools ? { allowedTools: (allowedTools as string[]).map(name => name.replace(/^pal\./, "yomni.")) } : {}),
    ...(validation ? { validation } : {}),
    body,
  };
}
export async function localSkill(
  file: string,
  invocationId?: string,
  fixedId?: string,
): Promise<LocalSkill> {
  file = await realpath(file);
  const root = dirname(file),
    text = await readDocument(file),
    parsed = document(text, basename(root));
  const { body: _body, validation, ...metadata } = parsed;
  return {
    root,
    file,
    revision: digest(text),
    ...(validation ? { validation } : {}),
    metadata: {
      ...metadata,
      id: fixedId ?? `yomni.skills.local.${digest(file.replace(/([/\\])\.yomni(?=[/\\])/g, "$1.pal").replace(/([/\\])yomni\./g, "$1pal.")).slice(0, 24)}`,
      invocationId: invocation(invocationId ?? basename(root)),
    },
  };
}
export async function readInstructions(skill: LocalSkill) {
  const text = await readDocument(skill.file);
  if (digest(text) !== skill.revision)
    throw new Error(
      "Skill source changed; refresh the skills catalog and try again",
    );
  return document(text, skill.metadata.name).body;
}
export async function scanSkills(
  root: string,
  signal: AbortSignal,
): Promise<LocalSkill[]> {
  const found: LocalSkill[] = [],
    visited = new Set<string>();
  let budget = 2000;
  async function visit(directory: string, depth: number) {
    signal.throwIfAborted();
    if (--budget < 0)
      throw new Error(
        "Skill directory has too many entries; choose a smaller root",
      );
    if (depth > 12) return;
    const canonical = await realpath(directory).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (!canonical || visited.has(canonical)) return;
    visited.add(canonical);
    const children = await readdir(canonical, { withFileTypes: true });
    if (children.some((entry) => entry.name === ".yomni-install.json")) return;
    if (children.some((entry) => entry.name === "SKILL.md" && entry.isFile())) {
      try {
        found.push(
          await localSkill(
            join(directory, "SKILL.md"),
            (relative(root, directory) || basename(directory)).replace(
              /\\/g,
              "/",
            ),
          ),
        );
      } catch {
        signal.throwIfAborted(); /* An invalid document must not hide other available skills. */
      }
    }
    for (const entry of children.sort((a, b) => a.name.localeCompare(b.name)))
      if (
        (entry.isDirectory() ||
          (entry.isSymbolicLink() &&
            (await stat(join(directory, entry.name))).isDirectory())) &&
        !entry.name.startsWith(".") &&
        !["node_modules", "templates", "examples"].includes(entry.name) &&
        !(depth === 0 && ["staging", "installed"].includes(entry.name))
      )
        await visit(join(directory, entry.name), depth + 1);
  }
  await visit(resolve(root), 0);
  return found;
}
export function resourceTree(skill: LocalSkill): Promise<SkillResourceTree> {
  return createDirectorySkillResources(skill.root).resources();
}
export function resourcePage(
  skill: LocalSkill,
  path: string,
  offset: number,
): Promise<SkillResourcePage> {
  return createDirectorySkillResources(skill.root).resource(path, offset);
}
