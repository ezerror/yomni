import { processCommandFixture } from "./process-command-fixture";
import { it, expect, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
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
    const processHost = processCommandFixture(lifetime.signal);
    const plugin = await builtPlugin("terminal");
    const contributions = await plugin.module.activate({
      ...processHost.api,
      pluginId: "pal.terminal",
      storagePath: "storage",
      signal: lifetime.signal,
      panels: { open: async () => {}, close: async () => {} },
      scopeSignal: () => lifetime.signal,
    } as never);
    const registry = processHost.registry;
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

it("panel action transport accepts schema-sized escaped input while commands reject oversized data", async () => {
  const { UiRegistry } =
    await import("../packages/plugin-host/src/ui-registry");
  const lifetime = new AbortController();
  const write = vi.fn();
  const uninstall = installRemoteWorkspaceTransport({
    file: async (name, args) =>
      name === "realpath" ? args[0] : { isDirectory: () => true },
    spawn() {
      throw new Error("unused");
    },
    pty: async () => ({
      pid: 1,
      cols: 100,
      rows: 30,
      write,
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
    const processHost = processCommandFixture(lifetime.signal);
    const plugin = await builtPlugin("terminal");
    const contributions = await plugin.module.activate({
      ...processHost.api,
      pluginId: "pal.terminal",
      resourcePath: plugin.resourcePath,
      storagePath: "storage",
      signal: lifetime.signal,
      scopeSignal: () => lifetime.signal,
      panels: { open: async () => {}, close: async () => {} },
    } as never);
    const panel = contributions!.ui!.find(
      (item) => item.id === "pal.terminal.panel",
    )!;
    const commands = processHost.registry;
    commands.register(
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
    const request = {
      id: panel.id,
      locale: "en",
      sessionId: context.sessionId,
    };
    const execute = (id: string, input: unknown) =>
      commands.executeBound(
        "pal.terminal",
        id,
        input,
        context,
        request,
        panel.commands!,
      );
    const tab = (await commands.executeBound(
      "pal.terminal",
      "pal.terminal.open",
      {},
      context,
      request,
      ["pal.terminal.open"],
    )) as { tabId: string };
    // Exercise the currently retained action adapter's limit with the actual
    // terminal declaration, then invoke the authoritative command validator.
    const ui = new UiRegistry(() => true);
    ui.register(
      "pal.terminal",
      {
        ...panel,
        actions: panel.commands!,
        render: async () => ({ title: "Terminal", children: [] }),
        async act(action) {
          await execute(action.id, JSON.parse(action.value!));
        },
      },
      lifetime.signal,
    );
    for (const data of ["x".repeat(5000), "\u0000".repeat(65536)]) {
      await ui.request(
        {
          ...request,
          action: {
            id: "pal.terminal.input",
            value: JSON.stringify({ tabId: tab.tabId, data }),
          },
        },
        context,
      );
      expect(write).toHaveBeenLastCalledWith(data);
    }
    await expect(
      execute("pal.terminal.input", {
        tabId: tab.tabId,
        data: "x".repeat(65537),
      }),
    ).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    uninstall();
  }
});
