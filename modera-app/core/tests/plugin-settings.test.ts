import { expect, it } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@modera/agent-host";
import { ToolRegistry } from "@modera/agent-host";
import { settingsRequestSchema } from "../apps/desktop/src/main/plugin-surfaces/policy";

it("accepts the built-in project ID for settings and leaves existence validation to the host", () => {
  expect(
    settingsRequestSchema.parse({
      kind: "settings",
      id: "example.settings",
      projectId: "default",
      locale: "zh-CN",
    }).projectId,
  ).toBe("default");
});

it("settings actions require activation, declared action and a permitted scope; disable cancels", async () => {
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    (_id, project) => project !== "other",
    async () => "storage",
  );
  let observed: AbortSignal | undefined;
  runtime.add({
    manifest: {
      declarations: {},
      apiVersion: 1,
      id: "example.settings",
      name: "Settings",
      version: "1",
      main: "index.cjs",
      permissions: [],
      frontends: { settings: { root: "ui", entry: "index.html" } },
      settings: { title: "Settings", frontend: "settings" },
    },
    load: async () => ({
      activate: async () => ({
        settings: {
          actions: ["scan", "wait"],
          async act(action, context) {
            observed = context.signal;
            if (action.id === "wait") return new Promise(() => {});
            return context.projectId ?? "global";
          },
        },
      }),
    }),
  });
  await expect(
    runtime.settingsAction("example.settings", null, { id: "scan" }),
  ).rejects.toThrow("unavailable");
  await runtime.reconcile(new Set(["example.settings"]));
  expect(
    await runtime.settingsAction("example.settings", null, { id: "scan" }),
  ).toBe("global");
  expect(
    await runtime.settingsAction("example.settings", "one", { id: "scan" }),
  ).toBe("one");
  await expect(
    runtime.settingsAction("example.settings", "other", { id: "scan" }),
  ).rejects.toThrow("unavailable");
  await expect(
    runtime.settingsAction("example.settings", null, { id: "invented" }),
  ).rejects.toThrow("unavailable");
  const pending = runtime.settingsAction("example.settings", "one", {
    id: "wait",
  });
  const rejected = expect(pending).rejects.toBeDefined();
  await runtime.reconcile(new Set());
  await rejected;
  expect(observed?.aborted).toBe(true);
});

it("settings commands accept structured data directly and expire with their source", async () => {
  const runtime = new PluginRuntime(
    new ToolRegistry(),
    () => true,
    async () => "storage",
  );
  const command = {
    id: "example.settings.read",
    title: "Read",
    readOnly: true,
    requiredPermissions: [],
    inputSchema: { type: "object" },
  };
  runtime.add({
    manifest: {
      apiVersion: 1,
      id: "example.settings",
      name: "Settings",
      version: "1",
      main: "index.cjs",
      permissions: [],
      contributions: ["commands"],
      declarations: { provides: { commands: [command] } },
      frontends: { settings: { root: "ui", entry: "index.html" } },
      settings: { title: "Settings", frontend: "settings" },
    },
    load: async () => ({
      activate: async () => ({
        commands: [
          {
            ...command,
            run: async (input, execution) => {
              if ((input as { wait?: boolean }).wait)
                return new Promise(() => {});
              return {
                input,
                project: execution.context.projectId,
                session: execution.context.sessionId,
              };
            },
          },
        ],
        settings: { commands: [command.id] },
      }),
    }),
  });
  try {
    await runtime.reconcile(new Set(["example.settings"]));
    expect(runtime.list()).toEqual(
      expect.arrayContaining([expect.objectContaining({ state: "active" })]),
    );
    const source = new AbortController();
    expect(
      await runtime.settingsCommand(
        "example.settings",
        "one",
        command.id,
        { text: "a\nb" },
        { signal: source.signal, locale: "en" },
      ),
    ).toEqual({ input: { text: "a\nb" }, project: "one", session: "" });
    await expect(
      runtime.settingsAction("example.settings", "one", {
        id: command.id,
        value: "{}",
      }),
    ).rejects.toThrow("unavailable");
    const pending = runtime.settingsCommand(
      "example.settings",
      "one",
      command.id,
      { wait: true },
      { signal: source.signal, locale: "en" },
    );
    const rejected = expect(pending).rejects.toThrow();
    source.abort(new Error("Settings closed"));
    await rejected;
  } finally {
    await runtime.close();
  }
});
