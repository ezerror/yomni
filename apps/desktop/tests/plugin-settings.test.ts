import { expect, it } from "vitest";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/tool-runtime";
import { settingsRequestSchema } from "../src/main/plugin-surfaces/policy";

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
              if ((input as { wait?: boolean }).wait) {
                await new Promise<void>((resolve) => {
                  if (execution.context.signal.aborted) resolve();
                  else
                    execution.context.signal.addEventListener(
                      "abort",
                      () => resolve(),
                      { once: true },
                    );
                });
              }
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
    await expect(
      runtime.settingsCommand("example.settings", "one", command.id, {}),
    ).rejects.toThrow("unavailable");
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
      runtime.settingsCommand(
        "example.settings",
        "one",
        "example.settings.unknown",
        {},
      ),
    ).rejects.toThrow("unavailable");
    expect(
      await runtime.settingsCommand(
        "example.settings",
        "other",
        command.id,
        {},
      ),
    ).toMatchObject({ project: "other" });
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
    const disabledCall = runtime.settingsCommand(
      "example.settings",
      "one",
      command.id,
      { wait: true },
    );
    const disabled = expect(disabledCall).rejects.toThrow();
    await runtime.reconcile(new Set());
    await disabled;
    await expect(
      runtime.settingsCommand("example.settings", "one", command.id, {}),
    ).rejects.toThrow("unavailable");
  } finally {
    await runtime.close();
  }
});

it.each([
  { actions: ["read"], act: async (): Promise<string> => "legacy" },
  { commands: [], actions: [], act: async (): Promise<string> => "legacy" },
  {},
])(
  "rejects obsolete or incomplete settings contributions: %j",
  async (settings) => {
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.settings",
        name: "Settings",
        version: "1",
        main: "index.cjs",
        permissions: [],
        declarations: {},
        frontends: { settings: { root: "ui", entry: "index.html" } },
        settings: { title: "Settings", frontend: "settings" },
      },
      load: async () => ({
        activate: async () => ({ settings: settings as never }),
      }),
    });
    try {
      await runtime.reconcile(new Set(["example.settings"]));
      expect(runtime.list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            state: "error",
            error: expect.stringContaining("Invalid settings contribution"),
          }),
        ]),
      );
    } finally {
      await runtime.close();
    }
  },
);
