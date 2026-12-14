import { namedUiOwner } from "./fixtures/named-ui-owner";
import { PUBLIC_COMMAND_DEFINITIONS } from "@yomni/contracts";
import { registerFileNavigation } from "../src/main/plugins/navigation/file-navigation-service";
import { PluginRuntime, parsePluginManifest } from "@yomni/plugin-host";
import { readPluginManifest } from "@yomni/plugin-host/testing";
import { builtOwnerSource } from "../../../tools/test-fixtures/agent-tools-runtime";
import { ProcessCommandService } from "../src/main/processes/process-command-service";
import { nativeWorkspaceSource } from "../src/main/platform/native-workspace-source";
import {
  REMOTE_WORKSPACE_READ,
  REMOTE_WORKSPACE_PROCESS,
} from "@yomni/contracts/ssh";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
vi.mock("node-pty", () => ({ spawn: vi.fn() }));
async function terminalRuntime(transport: {
  file: (name: string, args: any[]) => Promise<unknown>;
  spawn: () => never;
  pty: () => Promise<any>;
}) {
  const root = await mkdtemp(join(tmpdir(), "terminal-command-"));
  let processes!: ProcessCommandService;
  const runtime = new PluginRuntime(
    [
      {
        context: (entry) => ({
          panels: { open: async () => {}, close: async () => {} },
          processPort: (context: any, id: string) =>
            processes.port(entry.source.manifest.id, id, context),
        }),
      },
    ],
    () => true,
    async (id) => join(root, id),
  );
  processes = new ProcessCommandService(
    runtime,
    () => new AbortController().signal,
  );
  processes.register();
  registerFileNavigation(runtime);
  runtime.commands.register(
    "yomni.host.interactions",
    PUBLIC_COMMAND_DEFINITIONS.filter(
      (definition) => definition.id === "yomni.toast.show",
    ).map((definition) => ({ ...definition, run: async () => "fixture-toast" })),
    new AbortController().signal,
    true,
  );
  runtime.add(namedUiOwner("conversation-views"));
  runtime.add(nativeWorkspaceSource());
  const models = readPluginManifest(
    new URL("../../../plugins/models/", import.meta.url),
  );
  const modelPermissions =
    models.declarations?.provides?.permissions?.filter(
      (permission) =>
        permission.id === "yomni.models.use" ||
        permission.id === "yomni.models.generate",
    ) ?? [];
  runtime.add({
    manifest: {
      id: models.id,
      name: models.name,
      version: models.version,
      apiVersion: models.apiVersion,
      main: "test",
      permissions: [],
      contributions: ["permissions"],
      declarations: { provides: { permissions: modelPermissions } },
    },
    load: async () => ({
      activate: async () => ({ permissions: modelPermissions }),
    }),
  });
  runtime.add(builtOwnerSource("terminal"));
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.remote",
      name: "Remote workspace protocol fixture",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.fs.read", "yomni.process.spawn"],
      declarations: {},
      provides: {
        "example.remote.read": REMOTE_WORKSPACE_READ,
        "example.remote.process": REMOTE_WORKSPACE_PROCESS,
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.remote.read": {
            ...REMOTE_WORKSPACE_READ,
            methods: {
              status: {
                requiredPermissions: ["yomni.fs.read"],
                call: async () => ({ connected: () => true }),
              },
              file: {
                requiredPermissions: ["yomni.fs.read"],
                call: async (input) => {
                  const value = input as { operation: string; args: any[] };
                  return transport.file(value.operation, value.args);
                },
              },
            },
          },
          "example.remote.process": {
            ...REMOTE_WORKSPACE_PROCESS,
            methods: {
              directory: {
                requiredPermissions: ["yomni.process.spawn"],
                call: async (input) => {
                  const value = input as { root: string; input: string };
                  return value.input.startsWith("ssh://")
                    ? value.input
                    : value.root;
                },
              },
              pty: {
                requiredPermissions: ["yomni.process.spawn"],
                call: async () => transport.pty(),
              },
              spawn: {
                requiredPermissions: ["yomni.process.spawn"],
                call: async () => transport.spawn(),
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.client",
      name: "Terminal consumer",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.process.spawn"],
      declarations: {
        consumes: {
          commands: ["open", "read"].map((name) => ({
            id: `yomni.terminal.${name}`,
            reason: "Use this public terminal operation",
          })),
        },
      },
    }),
    load: async () => ({ activate: async () => ({}) }),
  });
  async function close() {
    try {
      await runtime.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  try {
    await runtime.reconcile(
      new Set(runtime.list().map((row) => row.manifest.id)),
    );
    expect(
      runtime
        .list()
        .filter((row) => row.state !== "active")
        .map((row) => ({ id: row.manifest.id, error: row.error })),
    ).toEqual([]);
    return { runtime, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it("dispatches registered public terminal commands across plugins with scoped ownership", async () => {
  const lifetime = new AbortController();
  const f = await terminalRuntime({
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
    const registry = f.runtime.commands;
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
        "yomni.terminal." + name,
        input,
        ctx,
        { id: "example.client.panel", locale: "en", sessionId: ctx.sessionId },
        ["yomni.terminal." + name],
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
    await f.close();
  }
});

it("panel commands transport schema-sized escaped input directly and reject oversized data", async () => {
  const lifetime = new AbortController();
  const write = vi.fn();
  const f = await terminalRuntime({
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
    const commands = f.runtime.commands;
    const panel = f.runtime.ui
      .list("a")
      .find((item) => item.id === "yomni.terminal.panel")!;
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
        "yomni.terminal",
        id,
        input,
        context,
        request,
        panel.commands!,
      );
    const tab = (await commands.executeBound(
      "yomni.terminal",
      "yomni.terminal.open",
      {},
      context,
      request,
      ["yomni.terminal.open"],
    )) as { tabId: string };
    const ui = f.runtime.ui;
    for (const data of ["x".repeat(5000), "\u0000".repeat(65536)]) {
      await ui.command(request, context, "yomni.terminal.input", {
        tabId: tab.tabId,
        data,
      });
      expect(write).toHaveBeenLastCalledWith(data);
    }
    await expect(
      execute("yomni.terminal.input", {
        tabId: tab.tabId,
        data: "x".repeat(65537),
      }),
    ).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    await f.close();
  }
});
