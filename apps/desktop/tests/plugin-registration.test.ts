import { describe, expect, it } from "vitest";
import { definePlugin } from "../../../packages/plugin-sdk/src/registration";
import { PluginRuntime, type PluginSource } from "@yomni/plugin-host";

const manifest: PluginSource["manifest"] = {
  declarations: {
    provides: {
      commands: [
        {
          id: "example.files.read",
          title: "Read",
          readOnly: true,
          requiredPermissions: ["yomni.fs.read"],
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
        },
      ],
      ui: [{ id: "example.files.panel", slot: "yomni.ui.panel" }],
    },
  },
  apiVersion: 1,
  id: "example.files",
  name: "Files",
  version: "1.0.0",
  main: "index.cjs",
  permissions: ["yomni.fs.read"],
  extensions: ["yomni.ui.panel"],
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
      definePlugin((yomni) => {
        yomni.command.register({
          id: "example.files.read",
          title: "Read",
          readOnly: true,
          requiredPermissions: ["yomni.fs.read"],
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
        yomni.ui.register({
          id: "example.files.panel",
          slot: "yomni.ui.panel",
          frontend: "main",
          scope: "project",
          commands: ["example.files.read"],
          requiredPermissions: ["yomni.fs.read"],
          render: async () => ({ title: "Files", children: [] }),
        });
      }),
  } satisfies PluginSource;
}

describe("registration SDK and bound command host routing", () => {
  it("admits an absent optional command without granting a later implementation wider UI permissions", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    runtime.add({
      ...source(),
      manifest: {
        ...manifest,
        permissions: ["yomni.fs.read", "yomni.fs.write"],
        declarations: {
          provides: {
            ui: [{ id: "example.files.panel", slot: "yomni.ui.panel" }],
          },
          consumes: {
            commands: [
              {
                id: "yomni.fs.optional",
                reason: "Optional integration",
                optional: true,
              },
            ],
          },
        },
      },
      load: async () =>
        definePlugin((yomni) =>
          yomni.ui.register({
            id: "example.files.panel",
            slot: "yomni.ui.panel",
            frontend: "main",
            commands: ["yomni.fs.optional"],
            requiredPermissions: ["yomni.fs.read"],
            render: async () => ({ title: "Files", children: [] }),
          }),
        ),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.available(manifest.id)).toBe(true);
      const context = {
        projectId: "a",
        sessionId: "s",
        runId: "ui",
        signal: new AbortController().signal,
      };
      const request = {
        id: "example.files.panel",
        sessionId: "s",
        locale: "en",
      };
      await expect(
        runtime.ui.command(request, context, "yomni.fs.optional", {}),
      ).rejects.toThrow();
      runtime.commands.register(
        "yomni.fs",
        [
          {
            id: "yomni.fs.optional",
            title: "Write",
            visibility: "public",
            requiredPermissions: ["yomni.fs.write"],
            inputSchema: { type: "object" },
            run: async () => "forbidden",
          },
        ],
        new AbortController().signal,
        true,
      );
      await expect(
        runtime.ui.command(request, context, "yomni.fs.optional", {}),
      ).rejects.toThrow();
    } finally {
      await runtime.close();
    }
  });

  it("publishes registered commands and runs the same handler through an admitted surface", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "storage",
    );
    runtime.add(source());
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.available(manifest.id)).toBe(true);
      expect(runtime.commands.list("a")).toEqual([]);
      const registered = runtime.commands.bound(
        manifest.id,
        "example.files.read",
      );
      expect(Object.hasOwn(registered, "surfaceOnly")).toBe(false);
      expect(Object.hasOwn(registered, "execute")).toBe(false);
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
      };
      expect(
        await runtime.ui.command(request, context, "example.files.read", {
          path: "file.txt",
        }),
      ).toEqual({
        input: { path: "file.txt" },
        workspace: "/a",
        project: "a",
      });
      await expect(
        runtime.ui.command(request, context, "other.read", {}),
      ).rejects.toThrow("UI command unavailable");
      await expect(
        runtime.ui.command(request, context, "example.files.read", { path: 1 }),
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
      manifest: {
        ...files.manifest,
        declarations: {
          provides: {
            ...files.manifest.declarations!.provides,
            commands: [
              {
                id: "example.files.read",
                title: "Read",
                readOnly: true,
                requiredPermissions: ["yomni.fs.read"],
                inputSchema: {
                  type: "object",
                  properties: { path: { type: "string" } },
                  required: ["path"],
                  additionalProperties: false,
                },
                visibility: "public",
              },
            ],
          },
        },
      },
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
        declarations: {
          provides: {
            commands: [
              {
                id: "example.review.inspect",
                title: "Inspect",
                readOnly: true,
                requiredPermissions: ["yomni.fs.read"],
                inputSchema: { type: "object" },
              },
            ],
          },
          consumes: {
            commands: [{ id: "example.files.read", reason: "Inspect file" }],
          },
        },
        id: "example.review",
        name: "Review",
        extensions: [],
        frontends: {},
      },
      load: async () =>
        definePlugin((yomni) => {
          yomni.command.register({
            id: "example.review.inspect",
            title: "Inspect",
            readOnly: true,
            requiredPermissions: ["yomni.fs.read"],
            inputSchema: { type: "object" },
            run: (input, execution) =>
              execution.command.execute("example.files.read", input),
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

  it.each(["a", "b"])(
    "permanently revokes in-flight composition when %s is disabled application-wide",
    async (owner) => {
      const enabled = new Set(["a", "b"]);
      const runtime = new PluginRuntime(
        [],
        (id) => enabled.has(id),
        async () => "storage",
      );
      const finishes: Array<(value: string) => void> = [];
      const signals: AbortSignal[] = [];
      for (const id of ["a", "b"])
        runtime.add({
          manifest: {
            ...manifest,
            id,
            name: id,
            declarations: {
              provides: {
                commands: [
                  {
                    id: id + ".read",
                    title: "Read",
                    visibility: "public",
                    readOnly: true,
                    requiredPermissions: ["yomni.fs.read"],
                    inputSchema: { type: "object" },
                  },
                ],
              },
              consumes: {
                commands:
                  id === "a" ? [{ id: "b.read", reason: "Read provider" }] : [],
              },
            },
            frontends: {},
            extensions: [],
          },
          load: async () =>
            definePlugin((yomni) => {
              yomni.command.register({
                id: `${id}.read`,
                title: "Read",
                visibility: "public",
                readOnly: true,
                requiredPermissions: ["yomni.fs.read"],
                inputSchema: { type: "object" },
                run: (_, execution) => {
                  if (id === "a")
                    return execution.command.execute("b.read", {});
                  signals.push(execution.context.signal);
                  return new Promise<string>((resolve) =>
                    finishes.push(resolve),
                  );
                },
              });
            }),
        });
      const run = () =>
        runtime.commands.executeBound(
          "a",
          "a.read",
          {},
          {
            projectId: "p",
            sessionId: "s",
            runId: "ui",
            signal: new AbortController().signal,
          },
          { id: "a.panel", sessionId: "s", locale: "en" },
          ["a.read"],
        );
      try {
        await runtime.reconcile(new Set(["a", "b"]));
        const old = run();
        const rejected = expect(old).rejects.toThrow("PLUGIN_DEACTIVATED");
        enabled.delete(owner);
        let stopped = false;
        const stopping = runtime.reconcile(new Set(["a", "b"])).then(() => {
          stopped = true;
        });
        await rejected;
        expect(signals[0]?.aborted).toBe(true);
        expect(stopped).toBe(false);
        finishes[0]!("old result");
        await stopping;
        expect(runtime.available(owner)).toBe(false);
        enabled.add(owner);
        await runtime.reconcile(new Set(["a", "b"]));
        await expect(old).rejects.toThrow("PLUGIN_DEACTIVATED");
        const fresh = run();
        expect(signals[1]?.aborted).toBe(false);
        finishes[1]!("fresh result");
        expect(await fresh).toBe("fresh result");
      } finally {
        await runtime.close();
      }
    },
  );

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
        definePlugin((yomni) =>
          yomni.ui.register({
            id: "example.files.panel",
            slot: "yomni.ui.panel",
            frontend: "main",
            commands: ["other.read"],
            requiredPermissions: [],
            render: async () => ({ title: "Files", children: [] }),
          }),
        ),
    });
    try {
      await runtime.reconcile(new Set([manifest.id]));
      expect(runtime.available(manifest.id)).toBe(false);
    } finally {
      await runtime.close();
    }
  });
});
