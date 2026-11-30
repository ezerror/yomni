import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import type {
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type { SkillMetadata, SkillResourceTree } from "@yomni/contracts/skills";
import { SKILL_SOURCE_CONTRACT } from "@yomni/contracts/skills";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectorsOwner } from "./owner";
import {
  skillResourcePaths,
  skillRevision,
  type McpSkillEntry,
} from "./mcp-skills";

const revision = "mcp-skills-v1";
const sourceRequest = z.object({
  id: z.string().max(500),
  revision: z.literal(revision),
  contentVersion: z.string().regex(/^[0-9a-f]{64}$/),
  execution: z.unknown().optional(),
});
const scope = (context: ServiceCallContext) => ({
  projectId: context.projectId ?? null,
  ...(context.sessionId ? { sessionId: context.sessionId } : {}),
});
type Locator = { id: string; name: string; uri: string };
function instructions(text: string, skill: McpSkillEntry) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (
    !header ||
    !isDeepStrictEqual(
      parse(header[1]!, { maxAliasCount: 0 }),
      skill.frontmatter,
    )
  )
    throw new Error(
      "MCP skill frontmatter differs from the published manifest",
    );
  return text.slice(header[0].length);
}
function tree(skill: McpSkillEntry): SkillResourceTree {
  const entries = new Map<string, "file" | "directory">();
  for (const path of skillResourcePaths(skill)) {
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index++)
      entries.set(segments.slice(0, index).join("/"), "directory");
    entries.set(path, "file");
  }
  return {
    entries: [...entries]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, kind]) => ({ path, kind })),
  };
}
function page(path: string, text: string, offset: number) {
  const data = Buffer.from(text, "utf8");
  if (
    offset > data.length ||
    (offset < data.length && (data[offset]! & 0xc0) === 0x80)
  )
    throw new Error("Use a byte offset from the preceding skill resource page");
  let end = Math.min(data.length, offset + 16_384);
  while (end < data.length && (data[end]! & 0xc0) === 0x80) end--;
  return {
    path,
    content: data.toString("utf8", offset, end),
    nextOffset: end < data.length ? end : null,
  };
}
export function mcpSkillSource(
  owner: ConnectorsOwner,
  pluginId: string,
): PluginService {
  const locators = new Map<string, Locator>();
  function publish(
    server: { id: string; name: string },
    entry: McpSkillEntry,
    identity: string,
  ): SkillMetadata {
    const key = createHash("sha256")
      .update(JSON.stringify([server.id, entry.uri]))
      .digest("hex");
    const id = `${pluginId}.mcp.${key}`;
    const scopeName =
      server.name
        .trim()
        .replace(/[^a-z0-9_-]+/gi, "-")
        .slice(0, 50) || "MCP";
    const serverSuffix = createHash("sha256")
      .update(server.id)
      .digest("hex")
      .slice(0, 8);
    locators.delete(id);
    locators.set(id, { ...server, uri: entry.uri });
    if (locators.size > 4_000) locators.delete(locators.keys().next().value!);
    return {
      id,
      name: entry.frontmatter.name,
      invocationId: `${scopeName}-${serverSuffix}:${entry.frontmatter.name}-${key.slice(0, 8)}`,
      description: entry.frontmatter.description,
      remoteSource: { ...server, uri: entry.uri },
      contentVersion: skillRevision(entry, identity),
      ...(entry.resources === "dynamic"
        ? { unavailableReason: "dynamic-content" as const }
        : {}),
    };
  }
  const method = (
    call: NonNullable<PluginService["methods"]>[string]["call"],
  ) => ({
    requiredPermissions: ["yomni.storage.read"],
    call: (input: unknown, context: ServiceCallContext) => {
      assertServiceCallPermissions(context, ["yomni.storage.read"], {
        readOnly: true,
      });
      return call(input, context);
    },
  });
  async function use<T>(
    input: z.infer<typeof sourceRequest>,
    context: ServiceCallContext,
    action: (
      entry: McpSkillEntry,
      read: (path: string) => Promise<string>,
    ) => Promise<T>,
  ): Promise<T> {
    const server = locators.get(input.id);
    if (!server) throw new Error("Refresh MCP skills and try again");
    return owner.withSkills(
      server.id,
      scope(context),
      context.signal,
      async (transport, identity, signal) => {
        const current = await transport.get(server.uri, signal);
        if (skillRevision(current, identity) !== input.contentVersion)
          throw new Error(
            "MCP skill content changed. Refresh to review the new version.",
          );
        const result = await action(current, (path) =>
          transport.read(current, path, signal),
        );
        if (
          skillRevision(await transport.get(server.uri, signal), identity) !==
          input.contentVersion
        )
          throw new Error("MCP skill changed during the read");
        return result;
      },
    );
  }
  return {
    ...SKILL_SOURCE_CONTRACT,
    methods: {
      catalog: method(async (_input, context) => {
        const current = scope(context);
        const catalogs = await Promise.all(
          owner
            .skillServers(current)
            .map((server) =>
              owner
                .withSkills(
                  server.id,
                  current,
                  context.signal,
                  async (transport, identity, signal) =>
                    (await transport.list(signal)).map((entry) =>
                      publish(server, entry, identity),
                    ),
                )
                .catch(() => []),
            ),
        );
        context.signal.throwIfAborted();
        return {
          revision,
          skills: catalogs.flat().slice(0, 500),
          supportsLookup: true,
        };
      }),
      lookup: method(async (raw, context) => {
        const input = z
          .object({ sourceId: z.string().max(200), uri: z.string().max(2048) })
          .strict()
          .parse(raw);
        const current = scope(context);
        const servers = owner.skillServers(current);
        const named = servers.filter(({ name }) => name === input.sourceId);
        const server =
          servers.find(({ id }) => id === input.sourceId) ??
          (named.length === 1 ? named[0] : undefined);
        if (!server && named.length > 1)
          throw new Error("Choose a uniquely named MCP skill source");
        if (!server) return null;
        try {
          const metadata = await owner.withSkills(
            server.id,
            current,
            context.signal,
            async (transport, identity, signal) =>
              publish(server, await transport.get(input.uri, signal), identity),
          );
          return { revision, metadata };
        } catch (error) {
          if (
            error instanceof McpError &&
            error.code === ErrorCode.InvalidParams
          )
            return null;
          throw error;
        }
      }),
      validate: method(async (input, context) => {
        const request = sourceRequest.strict().parse(input);
        try {
          return await use(request, context, async () => true);
        } catch {
          context.signal.throwIfAborted();
          return false;
        }
      }),
      read: method(async (input, context) =>
        use(sourceRequest.strict().parse(input), context, async (entry, read) =>
          instructions(await read("SKILL.md"), entry),
        ),
      ),
      resources: method(async (input, context) =>
        use(sourceRequest.strict().parse(input), context, async (entry) =>
          tree(entry),
        ),
      ),
      resource: method(async (raw, context) => {
        const input = sourceRequest
          .extend({
            path: z.string().min(1).max(2048),
            offset: z.number().int().min(0),
          })
          .strict()
          .parse(raw);
        return use(input, context, async (_entry, read) =>
          page(input.path, await read(input.path), input.offset),
        );
      }),
    },
  };
}
