import { describe, expect, it } from "vitest";
import { definePlugin } from "../packages/plugin-sdk/src/registration";
import { PluginRuntime, type PluginSource } from "@modera/plugin-host";

const manifest: PluginSource["manifest"] = {
  apiVersion: 1,
  id: "example.files",
  name: "Files",
  version: "1.0.0",
  main: "index.cjs",
  permissions: ["workspace.read"],
  extensions: ["ui.panel"],
  contributions: ["commands"],
  frontends: { main: { root: "ui", entry: "index.html" } },
};

function source() {
  return {
    manifest,
    readFrontend: async () => ({
      mime: "text/html",
      body: Buffer.from("page"),
    }),
    load: async () =>
      definePlugin((modera) => {
        modera.commands.register({
          id: "example.files.read",
          title: "Read",
          readOnly: true,
          requiredPermissions: ["workspace.read"],
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
          run: (input, execution) => ({
            input,
            workspace: execution.context.workspacePath,
            project: execution.context.projectId,
          }),
        });
        modera.ui.register({
          id: "example.files.panel",
          slot: "ui.panel",
          frontend: "main",
          scope: "project",
          commands: ["example.files.read"],
          requiredPermissions: ["workspace.read"],
          render: async () => ({ title: "Files", children: [] }),
        });
      }),
  } satisfies PluginSource;
}

describe("registration SDK and bound command host routing", () => {
  it("publishes registered commands and runs the same handler through an admitted surface", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    runtime.add(source());
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.available(manifest.id, "a")).toBe(true);
      expect(runtime.commands.list("a")).toEqual([]);
      const registered = runtime.commands.bound(
        manifest.id,
        "example.files.read",
      );
      expect(registered.surfaceOnly).toBeUndefined();
      expect(registered.execute).toBeUndefined();
      expect(runtime.ui.list("a")[0]?.commands).toEqual(["example.files.read"]);
      const context = {
        sessionId: "s",
        projectId: "a",
        workspacePath: "/a",
        runId: "ui",
        signal: new AbortController().signal,
      };
      const request = {
        id: "example.files.panel",
        sessionId: "s",
        locale: "en",
        action: { id: "example.files.read", value: '{"path":"file.txt"}' },
      };
      expect((await runtime.ui.request(request, context)).data).toEqual({
        commandResult: {
          input: { path: "file.txt" },
          workspace: "/a",
          project: "a",
        },
      });
      await expect(
        runtime.ui.request(
          { ...request, action: { id: "other.read", value: "{}" } },
          context,
        ),
      ).rejects.toThrow("UI action unavailable");
      await expect(
        runtime.ui.request(
          {
            ...request,
            action: { id: "example.files.read", value: '{"path":1}' },
          },
          context,
        ),
      ).rejects.toThrow("Invalid command input");
      await runtime.close();
      await expect(runtime.ui.request(request, context)).rejects.toThrow();
    } finally {
      await runtime.close();
    }
  });

  it("dispatches a registered caller to another plugin through runtime scope and permission checks", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    const files = source();
    runtime.add({
      ...files,
      load: async () => {
        const module = await files.load();
        return {
          ...module,
          activate: async (context) => {
            const contributions = await module.activate(context);
            if (!contributions)
              throw new Error("Missing fixture contributions");
            return {
              ...contributions,
              commands: contributions.commands!.map((command) => ({
                ...command,
                visibility: "public" as const,
              })),
            };
          },
        };
      },
    });
    runtime.add({
      manifest: {
        ...manifest,
        id: "example.review",
        name: "Review",
        extensions: [],
        frontends: {},
      },
      load: async () =>
        definePlugin((modera) => {
          modera.commands.register({
            id: "example.review.inspect",
            title: "Inspect",
            readOnly: true,
            requiredPermissions: ["workspace.read"],
            inputSchema: { type: "object" },
            run: (input, execution) =>
              execution.commands.execute("example.files.read", input),
          });
        }),
    });
    try {
      await runtime.reconcile(new Set([manifest.id, "example.review"]));
      const result = await runtime.commands.executeBound(
        "example.review",
        "example.review.inspect",
        { path: "docs/a.ts" },
        {
          sessionId: "s",
          projectId: "a",
          workspacePath: "/a",
          runId: "ui",
          signal: new AbortController().signal,
        },
        { id: "example.review.panel", sessionId: "s", locale: "en" },
        ["example.review.inspect"],
      );
      expect(result).toEqual({
        input: { path: "docs/a.ts" },
        workspace: "/a",
        project: "a",
      });
    } finally {
      await runtime.close();
    }
  });

  it("rejects a surface admitting a command outside its owner", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    const plugin = source();
    runtime.add({
      ...plugin,
      load: async () =>
        definePlugin((modera) =>
          modera.ui.register({
            id: "example.files.panel",
            slot: "ui.panel",
            frontend: "main",
            commands: ["other.read"],
            requiredPermissions: [],
            render: async () => ({ title: "Files", children: [] }),
          }),
        ),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.available(manifest.id, "a")).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});
