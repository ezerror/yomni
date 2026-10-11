import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import { parse } from "yaml";
import { z } from "zod";
import type { PluginSource } from "@modera/plugin-host";

async function readBounded(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(20_001);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 20_000) throw new Error("SKILL.md must be at most 20 KB");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      buffer.subarray(0, bytesRead),
    );
  } finally {
    await file.close();
  }
}
/** Data-only import; no JavaScript entry point is evaluated. The body is read on demand. */
export async function localSkillSource(
  path: string,
  bundledId?: string,
): Promise<PluginSource> {
  const file = await realpath(path);
  const source = await readBounded(file);
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!match)
    throw new Error(
      "SKILL.md needs YAML front matter with name and description",
    );
  const metadata = parse(match[1]!, { maxAliasCount: 0 }) as Record<
    string,
    unknown
  >;
  if (
    !metadata ||
    typeof metadata.name !== "string" ||
    typeof metadata.description !== "string"
  )
    throw new Error("Skill name and description are required");
  if (
    !metadata.name.trim() ||
    metadata.name.length > 120 ||
    metadata.description.length > 1500
  )
    throw new Error("Invalid skill metadata length");
  const id =
    bundledId ??
    `skill.${createHash("sha256").update(file).digest("hex").slice(0, 24)}`;
  const skill = {
    ...(metadata.sourceValidation === undefined
      ? {}
      : {
          sourceValidation: z
            .object({
              pluginId: z.string().min(1).max(200),
              reference: z.string().min(1).max(4000),
            })
            .strict()
            .parse(metadata.sourceValidation),
        }),
    id,
    name: metadata.name,
    description: metadata.description,
    rootPath: dirname(file),
  };
  return {
    manifest: {
      apiVersion: 1,
      id,
      kind: "skill",
      name: skill.name,
      description: skill.description,
      version: "1.0.0",
      main: "SKILL.md",
      permissions: [],
      skills: [skill],
    },
    load: async () => ({
      activate: async () => ({
        skills: [
          {
            ...skill,
            read: async (context) => {
              context.signal.throwIfAborted();
              return readBounded(file);
            },
          },
        ],
      }),
    }),
  };
}
