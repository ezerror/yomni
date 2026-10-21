import { expect, it, vi } from "vitest";
import type { PluginContext, PluginCommandExecution } from "@modera/contracts";
import { activate } from "../../../../plugins/pal-imagegen/src/index";
import declaration from "../../../../plugins/pal-imagegen/pal-manifest.json";
import packageJson from "../../../../plugins/pal-imagegen/package.json";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { parsePluginManifest, parsePluginPackage } from "@modera/plugin-host";
import { registerConnectionTaskCommands } from "../apps/desktop/src/main/connections/connection-task-commands";
const manifest = parsePluginPackage(packageJson, declaration).manifest;

const context = {
  workspacePath: "project",
  projectId: "p",
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
const local = () => ({
  hasSecret: vi.fn(async () => false),
  getSecret: vi.fn(async () => undefined as string | undefined),
  setSecret: vi.fn(async () => {}),
  deleteSecret: vi.fn(async () => {}),
  protect: async (text: string) => text,
  unprotect: async (text: string) => text,
  cookies: async () => [],
  setCookie: async () => {},
});
it("activates the real plugin with generic connections and backend-owned secrets", async () => {
  const tools = new ToolRegistry();
  const storage = local();
  const runtime: AgentPluginRuntime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => "storage",
    undefined,
    undefined,
    undefined,
    () => storage,
    undefined,
    undefined,
    undefined,
    undefined,
    [
      {
        context: (entry) => ({
          command: (bound) => {
            bound ??= runtime.commands.currentContext();
            if (!bound) throw new Error("No invoking operation");
            const current = bound;
            return {
              execute: (id, input) =>
                runtime.commands.executeBound(
                  entry.source.manifest.id,
                  id,
                  input,
                  current,
                  {
                    id: entry.source.manifest.id,
                    sessionId: current.sessionId,
                    locale: "en",
                  },
                  [id],
                ),
            };
          },
        }),
      },
    ],
  );
  const dispose = registerConnectionTaskCommands(runtime, () => ({
    list: async () => [],
    run: async () => ({ output: "{}" }),
  }));
  runtime.add({
    manifest: parsePluginManifest(manifest),
    load: async () => ({ activate }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.list()[0]?.error).toBeUndefined();
    expect(runtime.available(manifest.id)).toBe(true);
    expect(tools.get("image_generate")).toBeDefined();
    expect(
      await runtime.settingsCommand(
        manifest.id,
        null,
        "pal.imagegen.status",
        {},
      ),
    ).toEqual({ configured: false, connections: [] });
    await runtime.settingsCommand(
      manifest.id,
      null,
      "pal.imagegen.credentials.save",
      { key: "secret" },
    );
    expect(storage.setSecret).toHaveBeenCalledWith("openai-api-key", "secret");
  } finally {
    dispose();
    await runtime.close();
  }
});
it("builds the CLI business request in the plugin and does not fall back after failure", async () => {
  const storage = local();
  const dispatch = vi.fn(async (id: string, _input: unknown) => {
    if (id === "pal.host.connections.run")
      return {
        output: JSON.stringify({ path: "saved.png", kind: "generated-image" }),
        images: [],
      };
    throw new Error("Unexpected command");
  });
  const host = {
    localData: storage,
    commands: () => ({ execute: dispatch }),
    signal: context.signal,
    config: {
      read: async () => ({
        values: {
          provider: "codex-cli",
          connectionId: "account",
          cliModel: "cli-model",
        },
      }),
    },
  } as unknown as PluginContext;
  const plugin = await activate(host);
  if (!plugin) throw new Error("Missing contributions");
  const command = plugin.commands!.find(
    (c) => c.id === "pal.imagegen.generate",
  )!;
  const result = await command.run({ prompt: "dog", references: ["dog.png"] }, {
    context,
  } as PluginCommandExecution);
  expect(result).toMatchObject({
    path: "saved.png",
    markdown: "![生成图片](<saved.png>)",
  });
  expect(dispatch).toHaveBeenCalledWith(
    "pal.host.connections.run",
    expect.objectContaining({
      capability: "pal.connection.image-generation",
      model: "cli-model",
      connectionId: "account",
      content: expect.stringContaining("dog"),
      references: ["dog.png"],
    }),
  );
  dispatch.mockRejectedValueOnce(new Error("quota exceeded"));
  await expect(
    command.run({ prompt: "dog" }, { context } as PluginCommandExecution),
  ).rejects.toThrow("quota exceeded");
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(storage.getSecret).not.toHaveBeenCalled();
});
