import { expect, it, vi } from "vitest";
import type { PluginContext } from "@modera/contracts";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { readFile } from "node:fs/promises";
const { activate } = (await import(
  /* @vite-ignore */ pluginPath("imagegen", "src/index.ts")
)) as { activate: import("@modera/contracts").PluginModule["activate"] };
const manifest = JSON.parse(
  await readFile(pluginPath("imagegen", "plugin.json"), "utf8"),
);
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { parsePluginManifest } from "@modera/plugin-host";
it("loads imagegen through the real runtime and exposes its settings and skill", async () => {
  const tools = new ToolRegistry();
  const service = {
    status: async () => ({ configured: false }),
    save: async () => {},
    clear: async () => {},
    generate: async () => ({}),
  };
  const runtime = new AgentPluginRuntime(
    tools,
    () => true,
    async () => "storage",
    undefined,
    undefined,
    undefined,
    () => ({
      protect: async (text) => text,
      unprotect: async (text) => text,
      cookies: async () => [],
      setCookie: async () => {},
      imagegen: service,
    }),
  );
  runtime.add({
    manifest: parsePluginManifest(manifest),
    load: async () => ({ activate }),
  });
  try {
    await runtime.reconcile(new Set([manifest.id]));
    expect(runtime.available(manifest.id)).toBe(true);
    expect(tools.get("image_generate")).toBeDefined();
    expect(
      await runtime.settingsAction(manifest.id, null, { id: "status" }),
    ).toEqual({ configured: false });
    const skillTool = tools.get("skills_execute")!.contribution;
    const result = await skillTool.execute(
      { action: "read", skillId: "modera.imagegen" },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    );
    expect(result).toMatchObject({ skillId: "modera.imagegen" });
  } finally {
    await runtime.close();
  }
});
it("publishes skill, settings and an approval-prepared paid tool without exposing credentials", async () => {
  const service = {
    status: vi.fn(async () => ({ configured: true })),
    save: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
    generate: vi.fn(async (_input: unknown, _context: unknown) => ({
      kind: "generated-image",
      path: "image.png",
    })),
  };
  const host = {
    localData: { imagegen: service },
    config: { read: async () => ({ values: { model: "gpt-image-1" } }) },
    signal: new AbortController().signal,
  } as unknown as PluginContext;
  const plugin = await activate(host);
  if (!plugin) throw new Error("Missing plugin contributions");
  const context = {
    workspacePath: "project",
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  expect(
    await plugin.settings!.act(
      { id: "saveCredential", value: JSON.stringify("secret") },
      context,
    ),
  ).toEqual({ configured: true });
  expect(service.save).toHaveBeenCalledWith("secret");
  expect(await plugin.skills![0]!.read(context)).toContain(
    "never automatically retry",
  );
  const tool = plugin.tools![0]!;
  expect(
    tool.isAvailable!({
      ...context,
      workspacePath: undefined,
    } as unknown as typeof context),
  ).toBe(false);
  expect(await tool.prepare!({ prompt: "image" }, context)).toMatchObject({
    executionTimeoutMs: 200000,
  });
  await tool.execute({ prompt: "image" }, context);
  expect(service.generate.mock.calls[0]?.[0]).toEqual({
    prompt: "image",
    model: "gpt-image-1",
  });
  expect(JSON.stringify(tool.definition)).not.toContain("secret");
});
it("passes the independent CLI provider configuration through the same image tool", async () => {
  const generate = vi.fn(async (_input: unknown, _context: unknown) => ({
    kind: "generated-image",
  }));
  const host = {
    localData: { imagegen: { generate } },
    config: {
      read: async () => ({
        values: {
          provider: "codex-cli",
          connectionId: "image-account",
          cliModel: "cli-model",
        },
      }),
    },
    signal: new AbortController().signal,
  } as unknown as PluginContext;
  const plugin = await activate(host);
  if (!plugin) throw new Error("Missing contributions");
  const tool = plugin.tools![0]!;
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  expect(await tool.prepare!({ prompt: "dog" }, context)).toMatchObject({
    executionTimeoutMs: 650000,
    preview: { operation: "Codex CLI image generation (uses account quota)" },
  });
  await tool.execute({ prompt: "dog", references: ["dog.png"] }, context);
  expect(generate.mock.calls[0]?.[0]).toEqual({
    prompt: "dog",
    references: ["dog.png"],
    model: "gpt-image-1.5",
    provider: "codex-cli",
    connectionId: "image-account",
    cliModel: "cli-model",
  });
});
