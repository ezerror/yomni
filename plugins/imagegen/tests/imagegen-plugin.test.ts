import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginContext } from "@yomni/contracts";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@yomni/plugin-host";
import {
  assertServiceCallPermissions,
  __bindPluginModule,
} from "@yomni/plugin-sdk";
import { activate } from "../src/index";
import declaration from "../yomni-manifest.json";
import packageJson from "../package.json";

const manifest = parsePluginPackage(packageJson, declaration).manifest;
const context = {
  workspacePath: "project",
  projectId: "p",
  sessionId: "s",
  runId: "r",
};
const scope = { projectId: "p", sessionId: "s" };
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=";
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});
async function fixture() {
  const storagePath = await mkdtemp(join(tmpdir(), "yomni-imagegen-test-"));
  closing.push(() => rm(storagePath, { recursive: true, force: true }));
  let revision = 0,
    values: Record<string, string> = { provider: "openai" };
  const storage = {
    hasSecret: vi.fn(async () => false),
    getSecret: vi.fn(async () => undefined as string | undefined),
    setSecret: vi.fn(async () => {}),
    deleteSecret: vi.fn(async () => {}),
    protect: async (text: string) => text,
    unprotect: async (text: string) => text,
    cookies: async () => [],
    setCookie: async () => {},
  };
  const runtime = new PluginRuntime(
    [{ context: () => ({ localData: storage }) }],
    () => true,
    async () => storagePath,
    undefined,
    () => ({
      read: async () => ({
        revision,
        values,
        inherited: {},
        overrides: {},
        sources: {},
      }),
    }),
  );
  const task = vi.fn(async (_input: unknown) => ({
    output: JSON.stringify({ provider: "codex-cli" }),
    images: [{ mimeType: "image/png", data: png }],
  }));
  const resources = vi.fn(async (id: string) =>
    id.endsWith(".read")
      ? { data: png }
      : id.endsWith(".save")
        ? { path: "saved.png", kind: "resource" }
        : undefined,
  );
  runtime.add({
    manifest: parsePluginManifest({
      id: "yomni.content",
      name: "Resource protocol fixture",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.fs.read", "yomni.fs.write"],
      declarations: {},
      provides: {
        "yomni.content.read": {
          contract: "yomni.content.resources.read",
          apiVersion: 1,
        },
        "yomni.content.write": {
          contract: "yomni.content.resources.write",
          apiVersion: 1,
        },
        "yomni.content.files": {
          contract: "yomni.filesystem.bytes",
          apiVersion: 1,
        },
      },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "yomni.content.read": {
            contract: "yomni.content.resources.read",
            apiVersion: 1,
            methods: {
              read: {
                requiredPermissions: ["yomni.fs.read"],
                call: async () => {
                  await resources("resources.read");
                  return {
                    bytes: Uint8Array.from(Buffer.from(png, "base64")),
                    mimeType: "image/png",
                  };
                },
              },
            },
          },
          "yomni.content.write": {
            contract: "yomni.content.resources.write",
            apiVersion: 1,
            methods: Object.fromEntries(
              ["prepare", "save", "remove"].map((method) => [
                method,
                {
                  requiredPermissions: ["yomni.fs.write"],
                  call: async () => resources(`resources.${method}`),
                },
              ]),
            ),
          },
          "yomni.content.files": {
            contract: "yomni.filesystem.bytes",
            apiVersion: 1,
            methods: {
              read: {
                requiredPermissions: ["yomni.fs.read"],
                call: async () => ({
                  bytes: Uint8Array.from(Buffer.from(png, "base64")),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.native-images",
      name: "Native image service",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: ["yomni.models.generate", "yomni.process.spawn"],
      provides: {
        "example.native-images.tasks": {
          contract: "yomni.models.connection-tasks",
          apiVersion: 1,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async () => ({
          services: {
            "example.native-images.tasks": {
              contract: "yomni.models.connection-tasks",
              apiVersion: 1,
              methods: {
                list: {
                  requiredPermissions: ["yomni.models.generate"],
                  call: async () => [],
                },
                run: {
                  requiredPermissions: [
                    "yomni.models.generate",
                    "yomni.process.spawn",
                  ],
                  call: async (input, call) => {
                    assertServiceCallPermissions(call, [
                      "yomni.models.generate",
                      "yomni.process.spawn",
                    ]);
                    return task(input);
                  },
                },
              },
            },
          },
        }),
      }),
  });
  const managerRoot = new URL("../../agent-tools/", import.meta.url);
  const managerPkg = JSON.parse(
    await readFile(new URL("package.json", managerRoot), "utf8"),
  );
  const managerDeclaration = JSON.parse(
    await readFile(new URL("yomni-manifest.json", managerRoot), "utf8"),
  );
  runtime.add({
    manifest: parsePluginPackage(managerPkg, managerDeclaration).manifest,
    load: async () => {
      const require = createRequire(import.meta.url),
        entry = fileURLToPath(new URL(managerPkg.exports, managerRoot));
      delete require.cache[require.resolve(entry)];
      return require(entry);
    },
  });
  runtime.add({ manifest, load: async () => __bindPluginModule({ activate }) });
  let actor!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.image-consumer",
      name: "Image tool consumer",
      version: "1",
      apiVersion: 1,
      main: "embedded",
      declarations: {},
      permissions: [
        "yomni.agent-tools.read",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
        "yomni.storage.read",
      ],
      consumes: {
        skillSource: {
          contract: "yomni.skills.source",
          apiVersion: 1,
          autoBind: true,
        },
        toolCatalog: {
          contract: "yomni.agent-tools.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        toolExecution: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        toolManagement: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        tools: {
          contract: "yomni.tools.provider",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    }),
    load: async () =>
      __bindPluginModule({
        activate: async (host) => {
          actor = host;
          return {};
        },
      }),
  });
  await runtime.reconcile(
    new Set([
      manifest.id,
      "example.native-images",
      "example.image-consumer",
      "yomni.agent-tools",
      "yomni.content",
    ]),
  );
  expect(
    runtime
      .list()
      .filter((row) => row.state === "error")
      .map((row) => ({ id: row.manifest.id, error: row.error })),
  ).toEqual([]);
  closing.push(async () => {
    await runtime.close();
  });
  const handle = actor.services!.tools!;
  const manager = new AgentToolsClient({
    catalog: actor.services!.toolCatalog!,
    execution: actor.services!.toolExecution!,
    management: actor.services!.toolManagement!,
  });
  await manager.setApprovalMode("ask");
  const catalog = () =>
    handle.call("catalog", { context }, scope) as Promise<{
      revision: string;
      definitions: { id: string; requiredPermissions: string[] }[];
    }>;
  const prepare = async (
    input: unknown = { prompt: "dog", references: ["dog.png"] },
  ) => {
    const current = await catalog(),
      ctx = { ...context, signal: new AbortController().signal };
    const executor = await manager.openExecutor(ctx);
    closing.push(() => executor.close());
    const call = { id: randomUUID(), name: "image_generate", input };
    const result = executor.execute(call, ctx);
    void result.catch(() => {});
    let approval = "";
    await vi.waitFor(async () => {
      approval =
        (await manager.approvals()).pending.find(
          (item) => item.call.id === call.id,
        )?.id ?? "";
      expect(approval).not.toBe("");
    });
    return { ...current, result, approval };
  };
  const execute = async (prepared: Awaited<ReturnType<typeof prepare>>) => {
    await manager.resolveApproval(prepared.approval, true).catch(() => {});
    return JSON.parse(await prepared.result);
  };
  return {
    runtime,
    storage,
    task,
    resources,
    catalog,
    skillSource: actor.services!.skillSource!,
    prepare,
    execute,
    setProvider: (provider: string) => {
      revision++;
      values = { provider, connectionId: "account", cliModel: "cli-model" };
    },
  };
}
it("activates through public services and keeps API mode independent of process permission", async () => {
  const f = await fixture();
  const skills = (await f.skillSource.call("catalog", {})) as {
    revision: string;
    skills: { id: string; invocationId: string }[];
  };
  expect(skills.skills).toEqual([
    expect.objectContaining({
      id: "yomni.imagegen.imagegen",
      invocationId: "yomni.imagegen",
    }),
  ]);
  expect(
    await f.skillSource.call("read", {
      id: skills.skills[0]!.id,
      revision: skills.revision,
    }),
  ).toContain("Use image_generate");
  const catalog = await f.catalog();
  expect(catalog.definitions[0]?.id).toBe("image_generate");
  expect(catalog.definitions[0]?.requiredPermissions).not.toContain(
    "yomni.process.spawn",
  );
  expect(
    await f.runtime.settingsCommand(
      manifest.id,
      null,
      "yomni.imagegen.status",
      {},
    ),
  ).toEqual({ configured: false, connections: [] });
  await f.runtime.settingsCommand(
    manifest.id,
    null,
    "yomni.imagegen.credentials.save",
    { key: "secret" },
  );
  expect(f.storage.setSecret).toHaveBeenCalledWith("openai-api-key", "secret");
});
it("snapshots authorized reference bytes into the native service and never falls back after failure", async () => {
  const f = await fixture();
  f.setProvider("codex-cli");
  const prepared = await f.prepare();
  expect(prepared.definitions[0]?.requiredPermissions).toContain(
    "yomni.process.spawn",
  );
  expect(await f.execute(prepared)).toMatchObject({ path: "saved.png" });
  expect(f.task).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        connectionId: "account",
        model: "cli-model",
        content: expect.stringContaining("dog"),
        references: [{ bytes: expect.any(Uint8Array) }],
      }),
    }),
  );
  f.task.mockRejectedValueOnce(new Error("quota exceeded"));
  expect(await f.execute(await f.prepare({ prompt: "dog" }))).toMatchObject({
    error: expect.stringContaining("quota exceeded"),
  });
  expect(f.task).toHaveBeenCalledTimes(2);
  expect(f.storage.getSecret).not.toHaveBeenCalled();
});
it("withdraws a pending preparation when provider configuration changes", async () => {
  const f = await fixture();
  const prepared = await f.prepare();
  f.setProvider("codex-cli");
  await f.catalog();
  expect(await f.execute(prepared)).toMatchObject({
    error: expect.stringMatching(/catalog|changed|cancel|unavailable/i),
  });
  expect(f.task).not.toHaveBeenCalled();
});
