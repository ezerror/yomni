import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";
import { z } from "zod";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export const MCP_SKILLS_EXTENSION = "io.modelcontextprotocol/skills";
const maxBytes = 16 * 1024 * 1024;
const file = z.object({
  uri: z.string().min(1).max(2048),
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  size: z.number().int().min(0).max(maxBytes),
});
const entry = z.object({
  uri: z.string().min(1).max(2048),
  frontmatter: z
    .object({
      name: z
        .string()
        .max(64)
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
      description: z.string().min(1).max(1024),
    })
    .passthrough(),
  resources: z.union([z.literal("dynamic"), z.array(file).min(1).max(512)]),
});
const page = z.object({
  skills: z.array(entry),
  nextCursor: z.string().optional(),
});
const item = z.object({ skill: entry });
export type McpSkillEntry = z.infer<typeof entry>;

function decodedSegments(path: string): string[] {
  return path.split("/").map((raw) => {
    const part = decodeURIComponent(raw);
    if (
      !part ||
      part === "." ||
      part === ".." ||
      /[/\\\u0000-\u001f\u007f]/.test(part)
    )
      throw new Error("MCP skill resource has an invalid path");
    return part;
  });
}
function entryRoot(uri: string) {
  if (
    !/^[a-z][a-z0-9+.-]*:\/\/[^/?#@]+\/.+\/?.*$/i.test(uri) ||
    /[?#\\\u0000-\u0020\u007f]/.test(uri) ||
    !uri.endsWith("/SKILL.md")
  )
    throw new Error("MCP skill must have an explicit SKILL.md resource URI");
  const root = uri.slice(0, -"/SKILL.md".length);
  const segments = decodedSegments(root.slice(root.indexOf("://") + 3));
  return { root, name: segments.at(-1) };
}
function validate(value: McpSkillEntry): McpSkillEntry {
  const { root, name } = entryRoot(value.uri);
  if (name !== value.frontmatter.name)
    throw new Error("MCP skill name does not match its resource URI");
  if (value.resources === "dynamic") return value;
  const paths = new Set<string>();
  let size = 0;
  let includesMain = false;
  for (const resource of value.resources) {
    if (
      !resource.uri.startsWith(root + "/") ||
      /[?#\\\u0000-\u0020\u007f]/.test(resource.uri)
    )
      throw new Error("MCP skill resource is outside its declared directory");
    const path = decodedSegments(resource.uri.slice(root.length + 1)).join("/");
    if (paths.has(path))
      throw new Error("MCP skill lists a resource more than once");
    paths.add(path);
    size += resource.size;
    if (resource.uri === value.uri) includesMain = true;
  }
  if (!includesMain || size > maxBytes)
    throw new Error(
      "MCP skill has an incomplete or oversized resource manifest",
    );
  return value;
}

export function skillRevision(value: McpSkillEntry, configuration: string) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        [
          configuration,
          value.uri,
          value.frontmatter,
          value.resources === "dynamic"
            ? "dynamic"
            : [...value.resources].sort((a, b) => a.uri.localeCompare(b.uri)),
        ],
        (_key, field) =>
          field && typeof field === "object" && !Array.isArray(field)
            ? Object.fromEntries(
                Object.keys(field)
                  .sort()
                  .map((key) => [key, field[key]]),
              )
            : field,
      ),
    )
    .digest("hex");
}
export function skillResourcePaths(skill: McpSkillEntry) {
  if (skill.resources === "dynamic") return [];
  const { root } = entryRoot(skill.uri);
  return skill.resources.map(({ uri }) =>
    decodedSegments(uri.slice(root.length + 1)).join("/"),
  );
}
export class McpSkills {
  constructor(
    private readonly client: Client,
    private readonly signal: AbortSignal,
  ) {}
  private options(signal?: AbortSignal) {
    return {
      signal: signal ? AbortSignal.any([signal, this.signal]) : this.signal,
      timeout: 15000,
    };
  }
  async list(signal?: AbortSignal) {
    const skills: McpSkillEntry[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const response = await this.client.request(
        { method: "skills/list", params: cursor ? { cursor } : {} },
        page,
        this.options(signal),
      );
      for (const skill of response.skills) {
        if (skills.length >= 2_000)
          throw new Error("MCP skill catalog exceeds 2,000 entries");
        skills.push(validate(skill));
      }
      cursor = response.nextCursor;
      if (cursor) {
        if (cursors.has(cursor) || cursors.size >= 100)
          throw new Error("MCP skill catalog did not finish pagination");
        cursors.add(cursor);
      }
    } while (cursor);
    return skills;
  }
  async get(uri: string, signal?: AbortSignal) {
    entryRoot(uri);
    const { skill } = await this.client.request(
      { method: "skills/get", params: { uri } },
      item,
      this.options(signal),
    );
    if (skill.uri !== uri)
      throw new Error("MCP server returned a different skill URI");
    return validate(skill);
  }
  async read(skill: McpSkillEntry, path: string, signal?: AbortSignal) {
    if (skill.resources === "dynamic")
      throw new Error(
        "This MCP skill does not publish a verifiable resource manifest",
      );
    const root = entryRoot(skill.uri).root;
    const resource = skill.resources.find(
      ({ uri }) =>
        decodedSegments(uri.slice(root.length + 1)).join("/") === path,
    );
    if (!resource)
      throw new Error("The file is absent from the MCP skill manifest");
    const response = await this.client.readResource(
      { uri: resource.uri },
      this.options(signal),
    );
    const [content] = response.contents;
    if (response.contents.length !== 1 || content?.uri !== resource.uri)
      throw new Error("MCP skill resource response does not match its URI");
    const data =
      "text" in content
        ? Buffer.from(content.text, "utf8")
        : Buffer.from(content.blob, "base64");
    if (
      data.length !== resource.size ||
      `sha256:${createHash("sha256").update(data).digest("hex")}` !==
        resource.digest
    )
      throw new Error("MCP skill resource failed size or digest verification");
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  }
}
