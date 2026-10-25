import { basename, dirname } from "@anypal/plugin-sdk/workspace-path";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { open, realpath } from "@anypal/plugin-sdk/workspace-fs";
import { parse } from "yaml";
import { z } from "zod";
import type { PluginSource } from "@anypal/plugin-host";

function splitDocument(source: string) {
  if (!source.startsWith("---\n") && !source.startsWith("---\r\n"))
    return { metadata: {} as Record<string, unknown>, body: source.trim() };
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!header)
    throw new Error("Skill front matter is missing a closing --- marker");
  const parsed: unknown = parse(header[1]!, { maxAliasCount: 0 });
  const metadata =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  return { metadata, body: source.slice(header[0].length).trim() };
}

function skillDocument(source: string, fallbackName: string) {
  const { metadata, body } = splitDocument(source);
  const name =
    typeof metadata.name === "string" && metadata.name
      ? metadata.name
      : fallbackName;
  const description =
    typeof metadata.description === "string" ? metadata.description : "";
  if (name.length > 120 || description.length > 1500)
    throw new Error("Invalid skill metadata length");
  const tools = Array.isArray(metadata["allowed-tools"])
    ? metadata["allowed-tools"]
    : typeof metadata["allowed-tools"] === "string"
      ? metadata["allowed-tools"].split(",")
      : [];
  const allowedTools = z
    .array(z.string().min(1).max(200))
    .max(100)
    .parse(
      tools
        .filter((tool): tool is string => typeof tool === "string")
        .map((tool) => tool.trim())
        .filter(Boolean),
    );
  return {
    name,
    description,
    allowedTools,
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
    // Snow removes one nested front matter block used by imported skill wrappers.
    body: body.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim(),
  };
}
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
  directoryId?: string,
): Promise<PluginSource> {
  const file = await realpath(path);
  const source = await readBounded(file);
  const invocationId = (
    directoryId ??
    bundledId?.split(".").at(-1) ??
    basename(dirname(file))
  )
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "");
  if (!invocationId || invocationId.length > 500)
    throw new Error("Invalid skill directory ID");
  const fallbackName = invocationId.split("/").at(-1)!;
  const { body: _body, ...metadata } = skillDocument(source, fallbackName);
  const id =
    bundledId ??
    `skill.${createHash("sha256").update(file).digest("hex").slice(0, 24)}`;
  const skill = {
    ...metadata,
    invocationId,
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
      declarations: {},
      skills: [skill],
    },
    load: async () => ({
      activate: async () => ({
        skills: [
          {
            ...skill,
            read: async (context) => {
              context.signal.throwIfAborted();
              const current = await readBounded(file);
              const { body, ...currentMetadata } = skillDocument(
                current,
                fallbackName,
              );
              if (!isDeepStrictEqual(currentMetadata, metadata))
                throw new Error(
                  "Skill metadata changed; refresh the available catalog before invoking it",
                );
              return body;
            },
          },
        ],
      }),
    }),
  };
}
