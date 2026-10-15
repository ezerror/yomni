import { it, expect } from "vitest";
import { builtPlugin } from "./built-plugin";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";
import { installRemoteWorkspaceTransport } from "../packages/plugin-sdk/src/workspace-transport";
it("dispatches registered public terminal commands across plugins with scoped ownership", async () => {
  const lifetime = new AbortController();
  const uninstall = installRemoteWorkspaceTransport({
    file: async (name, args) =>
      name === "realpath" ? args[0] : { isDirectory: () => true },
    spawn: () => {
      throw new Error("unused");
    },
    pty: async () => ({
      pid: 1,
      cols: 100,
      rows: 30,
      write() {},
      resize() {},
      kill() {},
      onData() {
        return { dispose() {} };
      },
      onExit() {
        return { dispose() {} };
      },
    }),
  });
  try {
    const plugin = await builtPlugin("terminal");
    const contributions = await plugin.module.activate({
      pluginId: "pal.terminal",
      storagePath: "storage",
      signal: lifetime.signal,
      panels: { open: async () => {}, close: async () => {} },
      scopeSignal: () => lifetime.signal,
    } as never);
    const registry = new CommandRegistry(
      () => true,
      () => ["process.spawn"],
    );
    registry.register(
      "pal.terminal",
      contributions!.commands!,
      lifetime.signal,
    );
    const context = {
      projectId: "a",
      sessionId: "session-a",
      workspacePath: "ssh://test/a",
      runId: "test",
      signal: lifetime.signal,
    };
    const execute = (name: string, input: unknown, ctx = context) =>
      registry.executeBound(
        "example.client",
        "pal.terminal." + name,
        input,
        ctx,
        { id: "example.client.panel", locale: "en", sessionId: ctx.sessionId },
        ["pal.terminal." + name],
      );
    const tab = (await execute("open", {})) as { tabId: string };
    expect(await execute("read", { tabId: tab.tabId })).toMatchObject({
      tabId: tab.tabId,
      sessionId: "session-a",
      cwd: "ssh://test/a",
    });
    await expect(
      execute(
        "read",
        { tabId: tab.tabId },
        { ...context, sessionId: "session-b" },
      ),
    ).rejects.toThrow("unavailable");
    await expect(
      execute("input", { tabId: tab.tabId, data: "x" }),
    ).rejects.toThrow();
  } finally {
    lifetime.abort();
    uninstall();
  }
});
