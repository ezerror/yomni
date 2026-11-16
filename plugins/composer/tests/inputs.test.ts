import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  PluginRuntime,
  parsePluginManifest,
  type PluginSource,
} from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import type { PluginContext, PluginService } from "@yomni/contracts/plugin";
import {
  ComposerInputsClient,
  COMPOSER_QUERY_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
} from "@yomni/plugin-sdk/composer";
import {
  composerSourceContributions,
  COMPOSER_SOURCE_CONTRACT,
} from "@yomni/plugin-sdk/composer-source";
const require = createRequire(import.meta.url),
  cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
async function fixture(extraCatalog?: PluginService["methods"]["catalog"]) {
  const root = await mkdtemp(join(tmpdir(), "composer-inputs-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "note.txt"), "File mention evidence");
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (id) => join(root, id),
  );
  cleanups.push(() => runtime.close());
  const own = (
    id: string,
    permissions: string[],
    services: Record<string, PluginService>,
  ): PluginSource => {
    const definitions = permissions
      .filter((permission) => permission.startsWith(id + "."))
      .map((id) => ({
        id,
        title: id,
        description: id,
        scope: "global" as const,
      }));
    return {
      manifest: parsePluginManifest({
        id,
        name: id,
        version: "1.0.0",
        apiVersion: 1,
        main: "test",
        permissions,
        contributions: ["permissions", "services"],
        provides: Object.fromEntries(
          Object.entries(services).map(([id, value]) => [
            id,
            {
              contract: value.contract,
              apiVersion: value.apiVersion,
              transport: value.transport ?? "clone",
            },
          ]),
        ),
        declarations: { provides: { permissions: definitions } },
      }),
      load: async () => ({
        activate: async () => ({ permissions: definitions, services }),
      }),
    };
  };
  runtime.add(
    own("yomni.ui-frames", ["yomni.ui-frames.read", "yomni.ui-frames.write"], {
      "yomni.ui-frames.views": {
        contract: "yomni.platform.ui-frames",
        apiVersion: 1,
        methods: {
          snapshot: {
            requiredPermissions: ["yomni.ui-frames.read"],
            call: async () => ({}),
          },
          action: {
            requiredPermissions: ["yomni.ui-frames.write"],
            call: async () => ({}),
          },
        },
      },
    }),
  );
  runtime.add(
    own("yomni.runs", ["yomni.runs.execute"], {
      "yomni.runs.commands": {
        contract: "yomni.runs.commands",
        apiVersion: 1,
        methods: {
          start: {
            requiredPermissions: ["yomni.runs.execute"],
            call: async () => ({}),
          },
        },
      },
    }),
  );
  const sessionId = randomUUID(),
    messages: unknown[] = [];
  runtime.add(
    own(
      "yomni.conversation-workflow",
      ["yomni.conversation-workflow.read", "yomni.conversation-workflow.write"],
      {
        "yomni.conversation-workflow.query": {
          contract: "yomni.conversations.workflow.query",
          apiVersion: 1,
          methods: {
            get: {
              requiredPermissions: ["yomni.conversation-workflow.read"],
              call: async () => ({ id: sessionId, messages }),
            },
          },
        },
        "yomni.conversation-workflow.write": {
          contract: "yomni.conversations.workflow.write",
          apiVersion: 1,
          methods: {
            appendUiMessage: {
              requiredPermissions: ["yomni.conversation-workflow.write"],
              call: async (raw) => {
                messages.push((raw as { args: unknown[] }).args[2]);
                return { id: sessionId, messages };
              },
            },
          },
        },
      },
    ),
  );
  runtime.add(
    own("yomni.app-workspaces", ["yomni.app-workspaces.read"], {
      "yomni.app-workspaces.context": {
        contract: "yomni.conversations.workspaces",
        apiVersion: 1,
        methods: {
          context: {
            requiredPermissions: ["yomni.app-workspaces.read"],
            call: async () => ({ path: root, source: "session" }),
          },
        },
      },
    }),
  );
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const observed = vi.fn();
  const command = {
    id: "example.inputs.read",
    title: "Read test file",
    requiredPermissions: ["yomni.fs.read"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    readOnly: true,
  };
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.inputs",
      name: "Input provider",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: [
        "yomni.fs.read",
        "yomni.history.write",
        "yomni.composer.read",
        "yomni.composer.coordinate",
      ],
      optionalPermissions: ["yomni.composer.read", "yomni.composer.coordinate"],
      contributions: ["commands", "services"],
      provides: { "example.inputs.composer-source": COMPOSER_SOURCE_CONTRACT },
      declarations: { provides: { commands: [command] } },
    }),
    load: async () => ({
      activate: async (host) =>
        composerSourceContributions(host, {
          commands: [
            {
              ...command,
              run: async (_input, execution) => {
                observed(execution.context);
                return readFile(
                  join(execution.context.workspacePath!, "note.txt"),
                  "utf8",
                );
              },
            },
          ],
          composer: [
            ...Array.from({ length: 40 }, (_, index) => ({
              id: `example.inputs.extra-${index}`,
              title: `Input ${index}`,
              kind: "command" as const,
              requiredPermissions: [],
              execute: async () => [],
            })),
            {
              id: "example.inputs.files",
              title: "Files",
              kind: "mentionProvider",
              requiredPermissions: ["yomni.fs.read"],
              search: async () => ({
                items: [{ id: "note.txt", title: "Note" }],
              }),
              resolve: async (_request, context) => ({
                text: (await host.command!(context).execute(
                  command.id,
                  {},
                )) as string,
                truncated: false,
              }),
            },
            {
              id: "example.inputs.message",
              title: "Visible message",
              kind: "command",
              requiredPermissions: ["yomni.history.write"],
              execute: async () => [
                { type: "appendMessage", text: "Visible command result" },
                { type: "appendMessage", text: "Second command result" },
              ],
            },
            {
              id: "example.inputs.wait",
              title: "Cancellable input",
              kind: "action",
              requiredPermissions: [],
              execute: async (_request, context) => {
                entered();
                await new Promise<void>((_resolve, reject) => {
                  context.signal.addEventListener(
                    "abort",
                    () => reject(context.signal.reason),
                    { once: true },
                  );
                });
                return [];
              },
            },
          ],
        }),
    }),
  });
  const directory = fileURLToPath(new URL("..", import.meta.url)),
    entry = join(directory, "dist/index.cjs");
  delete require.cache[entry];
  runtime.add({
    manifest: readPluginManifest(directory),
    load: async () => require(entry),
  });
  if (extraCatalog)
    runtime.add(
      own("example.extra", ["yomni.composer.read"], {
        "example.extra.source": {
          ...COMPOSER_SOURCE_CONTRACT,
          methods: { catalog: extraCatalog },
        },
      }),
    );
  let consumer!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.frontend",
      name: "Frontend",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.composer.read", "yomni.composer.write"],
      declarations: {},
      consumes: {
        query: { ...COMPOSER_QUERY_CONTRACT, autoBind: true },
        operations: { ...COMPOSER_OPERATIONS_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        consumer = host;
        return {};
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      "yomni.ui-frames",
      "yomni.runs",
      "yomni.conversation-workflow",
      "yomni.app-workspaces",
      "example.inputs",
      ...(extraCatalog ? ["example.extra"] : []),
      "yomni.composer",
      "example.frontend",
    ]),
  );
  expect(
    runtime
      .list()
      .filter((row) => row.state !== "active")
      .map((row) => [row.manifest.id, row.error]),
  ).toEqual([]);
  return {
    client: new ComposerInputsClient({
      query: consumer.services!.query!,
      operations: consumer.services!.operations!,
    }),
    sessionId,
    messages,
    observed,
    waiting,
  };
}
it("lists and resolves a file mention through the SDK producer and real command dispatcher with no project or fake Run", async () => {
  const f = await fixture(),
    scoped = f.client.withScope({ sessionId: f.sessionId });
  expect((await scoped.list()).map((entry) => entry.id)).toContain(
    "example.inputs.files",
  );
  expect(await scoped.list()).toHaveLength(43);
  expect(
    await scoped.call({
      id: "example.inputs.files",
      operation: "search",
      request: { locale: "en", query: "note" },
    }),
  ).toEqual({ items: [{ id: "note.txt", title: "Note" }] });
  expect(
    await scoped.call({
      id: "example.inputs.files",
      operation: "resolve",
      request: { locale: "en", query: "", resourceId: "note.txt" },
    }),
  ).toEqual({ text: "File mention evidence", truncated: false });
  expect(f.observed).toHaveBeenCalledWith(
    expect.objectContaining({ runId: "", sessionId: f.sessionId }),
  );
  expect(f.observed.mock.calls[0]![0]).not.toHaveProperty("projectId");
});
it("resolves a chosen input without querying unrelated plugin catalogs", async () => {
  const call = vi.fn(async () => {
    throw new Error("Unrelated provider unavailable");
  });
  const f = await fixture({ requiredPermissions: ["yomni.composer.read"], call });
  const scoped = f.client.withScope({ sessionId: f.sessionId });
  await expect(
    scoped.call({
      id: "example.inputs.files",
      operation: "search",
      request: { locale: "en", query: "note" },
    }),
  ).resolves.toEqual({ items: [{ id: "note.txt", title: "Note" }] });
  expect(call).not.toHaveBeenCalled();
});
it("persists a visible command result through the workflow owner and cancels an in-flight input action", async () => {
  const f = await fixture(),
    scoped = f.client.withScope({ sessionId: f.sessionId });
  await scoped.call({
    id: "example.inputs.message",
    operation: "execute",
    request: { locale: "en", query: "" },
  });
  expect(f.messages).toEqual([
    expect.objectContaining({
      role: "assistant",
      content: "Visible command result",
    }),
    expect.objectContaining({
      role: "assistant",
      content: "Second command result",
    }),
  ]);
  const requestId = randomUUID(),
    pending = scoped.call({
      id: "example.inputs.wait",
      operation: "execute",
      requestId,
      request: { locale: "en", query: "" },
    });
  const rejected = expect(pending).rejects.toThrow(/cancel/i);
  await f.waiting;
  await scoped.cancel(requestId);
  await rejected;
});
