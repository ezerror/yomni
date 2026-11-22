import { expect, it } from "vitest";
import { parsePluginManifest } from "../../../packages/plugin-host/src/manifest";
import { validateDeclarations } from "../../../packages/plugin-host/src/declarations";
import { CommandRegistry } from "../../../packages/plugin-host/src/command-registry";
import { PermissionRegistry } from "../../../packages/plugin-host/src/permission-registry";
import { definePlugin } from "../../../packages/plugin-sdk/src/registration";
import type { PluginContext } from "@yomni/contracts";
import { FILE_COMMAND_DEFINITIONS } from "@yomni/contracts";
import { PluginRuntime } from "../../../packages/plugin-host/src/runtime";
import { lightweightModule } from "../../../packages/plugin-host/src/lightweight";

const base = {
  apiVersion: 1,
  id: "example.notes",
  name: "Notes",
  version: "1.0.0",
  main: "index.cjs",
  contributions: ["commands", "permissions"],
};
const permission = {
  id: "example.notes.read",
  title: "读取笔记",
  description: "查询项目笔记",
  scope: "project" as const,
};
const command = {
  id: "example.notes.list",
  title: "Notes",
  visibility: "public" as const,
  readOnly: true,
  requiredPermissions: [permission.id],
  inputSchema: { type: "object" },
};

it("allows frontend panels to consume declared clone data services while retaining runtime and alias boundaries", () => {
  const input = {
    id: "example.project-panel",
    name: "Projects",
    version: "1.0.0",
    apiVersion: 1,
    lightweight: { frontend: "main" },
    frontends: { main: { root: "ui", entry: "index.html" } },
    permissions: ["yomni.app-projects.read", "yomni.app-projects.write"],
    declarations: {
      provides: {
        ui: [{ id: "example.project-panel.panel", slot: "yomni.ui.panel" }],
      },
    },
    consumes: {
      projects: {
        contract: "yomni.projects.catalog",
        apiVersion: 1,
        transport: "clone",
        autoBind: true,
      },
    },
  };
  const manifest = parsePluginManifest(input);
  expect(manifest.consumes?.projects).toEqual(input.consumes.projects);
  expect(manifest.main).toBe("");
  expect(() =>
    parsePluginManifest({
      ...input,
      consumes: { "bad-alias": input.consumes.projects },
    }),
  ).toThrow(/alias/);
  expect(() =>
    parsePluginManifest({
      ...input,
      consumes: {
        projects: { ...input.consumes.projects, transport: "reference" },
      },
    }),
  ).toThrow(/clone/);
  expect(() =>
    parsePluginManifest({
      ...input,
      provides: {
        "example.project-panel.data": {
          contract: "example.data",
          apiVersion: 1,
        },
      },
    }),
  ).toThrow(/backend contributions/);
});
it("derives permissions from provided and consumed commands without a second manifest array", () => {
  const manifest = parsePluginManifest({
    ...base,
    declarations: {
      provides: { permissions: [permission], commands: [command] },
      consumes: {
        commands: [{ id: "yomni.fs.read", reason: "Import a file" }],
      },
    },
  });
  expect(manifest.permissions).toEqual(["example.notes.read", "yomni.fs.read"]);
  expect(parsePluginManifest(manifest).permissions).toEqual(
    manifest.permissions,
  );
  expect(
    parsePluginManifest({
      ...base,
      declarations: {
        provides: {
          permissions: [{ ...permission, id: "example.shared.read" }],
        },
      },
    }).declarations?.provides?.permissions,
  ).toEqual([{ ...permission, id: "example.shared.read" }]);
});
it("registers one static permission/command definition and rejects changed metadata", async () => {
  const manifest = parsePluginManifest({
    ...base,
    declarations: {
      provides: { permissions: [permission], commands: [command] },
    },
  });
  const module = definePlugin((yomni) => {
    yomni.permissions.define(permission);
    yomni.command.register({ ...command, run: async () => [] });
  });
  const contribution = await module.activate({} as PluginContext);
  expect(() => validateDeclarations(manifest, contribution)).not.toThrow();
  expect(() =>
    validateDeclarations(manifest, {
      ...contribution,
      commands: [{ ...command, visibility: "private", run: () => [] }],
    }),
  ).toThrow("commands");
  expect(() =>
    validateDeclarations(manifest, { commands: contribution!.commands! }),
  ).toThrow("permissions");
  expect(() =>
    validateDeclarations(manifest, {
      ...contribution,
      permissions: [{ ...permission, title: "Changed permission" }],
    }),
  ).toThrow("permissions");
});
it("consumes admission is enforced by the same dispatcher and private commands stay private", async () => {
  const registry = new CommandRegistry(
    () => true,
    () => [],
    undefined,
    (owner, id) => owner !== "example.a" || id === "example.b.allowed",
  );
  const signal = new AbortController().signal;
  registry.register(
    "example.b",
    ["allowed", "other"].map((name) => ({
      id: `example.b.${name}`,
      title: name,
      visibility: "public",
      requiredPermissions: [],
      inputSchema: { type: "object" },
      run: () => name,
    })),
    signal,
  );
  const context = { projectId: "p", sessionId: "s", runId: "ui", signal };
  const request = { id: "panel", sessionId: "s", locale: "en" };
  await expect(
    registry.executeBound(
      "example.a",
      "example.b.allowed",
      {},
      context,
      request,
      ["example.b.allowed"],
    ),
  ).resolves.toBe("allowed");
  await expect(
    registry.executeBound(
      "example.a",
      "example.b.other",
      {},
      context,
      request,
      ["example.b.other"],
    ),
  ).rejects.toThrow("unavailable");
});
it("permission definitions have an owner and activation cleanup cannot delete a later definition", () => {
  const registry = new PermissionRegistry();
  const stop = registry.define("example.notes", [permission]);
  expect(registry.get(permission.id)?.title).toBe(permission.title);
  expect(() => registry.define("example.other", [permission])).toThrow();
  stop();
  registry.define("example.other", [{ ...permission, title: "New" }]);
  stop();
  expect(registry.get(permission.id)?.title).toBe("New");
  expect(registry.owner(permission.id)).toBe("example.other");
});
it("a lightweight panel can consume host file commands without duplicate permission declarations", async () => {
  const manifest = parsePluginManifest({
    apiVersion: 1,
    id: "example.preview",
    name: "Preview",
    version: "1.0.0",
    lightweight: { frontend: "main" },
    frontends: { main: { root: "ui", entry: "index.html" } },
    declarations: {
      provides: {
        ui: [{ id: "example.preview.panel", slot: "yomni.ui.panel" }],
      },
      consumes: { commands: [{ id: "yomni.fs.read", reason: "Preview" }] },
    },
  });
  expect(manifest.permissions).toEqual(["yomni.fs.read"]);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => "unused",
  );
  runtime.commands.register(
    "yomni.fs",
    FILE_COMMAND_DEFINITIONS.map((d) => ({
      ...d,
      run: () => ({ content: "file" }),
    })),
    new AbortController().signal,
    true,
  );
  runtime.add({
    manifest,
    load: async () => lightweightModule(manifest),
    readFrontend: async () => ({ body: new Uint8Array(), mime: "text/html" }),
  });
  await runtime.reconcile(new Set([manifest.id]));
  expect(runtime.ui.list("project")).toContainEqual(
    expect.objectContaining({
      id: "example.preview.panel",
      commands: ["yomni.fs.read"],
    }),
  );
  await runtime.close();
});

it("collects generic provider declarations in the SDK and checks them against the manifest", async () => {
  const capability = {
    id: "example.notes.preview",
    version: 1,
    title: "Preview",
    inputSchema: { type: "object" },
  };
  const provider = {
    id: "example.notes.viewer",
    capability: capability.id,
    version: 1,
    title: "Notes viewer",
    command: command.id,
  };
  const manifest = parsePluginManifest({
    ...base,
    declarations: {
      provides: {
        capabilities: [capability],
        providers: [provider],
        commands: [command],
        permissions: [permission],
      },
    },
  });
  const plugin = definePlugin((yomni) => {
    yomni.providers.define(capability);
    yomni.providers.register(provider);
    yomni.command.register({ ...command, run: async () => "preview" });
    yomni.permissions.define(permission);
  });
  const contributions = await plugin.activate({} as PluginContext);
  expect(manifest.contributions).toEqual(
    expect.arrayContaining(["capabilities", "providers"]),
  );
  expect(() => validateDeclarations(manifest, contributions)).not.toThrow();
  expect(() =>
    validateDeclarations(manifest, {
      ...contributions,
      providers: [{ ...provider, version: 2 }],
    }),
  ).toThrow("providers");
});
