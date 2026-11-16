import { expect, it, vi } from "vitest";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { PluginRuntime } from "@yomni/plugin-host";
import type { PluginContext, PluginManifest } from "@yomni/contracts/plugin";
import { buildPlugin } from "../tools/plugin-build/build.mjs";
import {
  writePluginPackage,
  writePluginMetadata,
} from "./fixtures/plugin-package";

it("runs a compiled CJS task after its launch RPC closes with its original scope and narrowed permissions", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-task-artifact-"));
  const sdk = fileURLToPath(
    new URL("../../../packages/plugin-sdk/", import.meta.url),
  );
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(root, "data", owner),
  );
  const producer = "example.artifact-tasks";
  const contract = { contract: "example.artifact-tasks", apiVersion: 1 };
  const read = {
    id: `${producer}.read`,
    title: "Read",
    readOnly: true,
    visibility: "public",
    requiredPermissions: ["yomni.fs.read"],
    inputSchema: { type: "object" },
  };
  const write = {
    ...read,
    id: `${producer}.write`,
    readOnly: false,
    requiredPermissions: ["yomni.fs.write"],
  };
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let caller!: PluginContext;
  const bare = (id: string): PluginManifest => ({
    id,
    name: id,
    version: "1.0.0",
    apiVersion: 1,
    main: "embedded",
    permissions: [],
    declarations: {},
  });
  try {
    const dependencies = join(root, "node_modules/@yomni/plugin-sdk");
    await mkdir(dependencies, { recursive: true });
    await cp(join(sdk, "package.json"), join(dependencies, "package.json"));
    await cp(join(sdk, "dist"), join(dependencies, "dist"), {
      recursive: true,
    });
    await mkdir(join(root, "src"));
    await writePluginPackage(root, {
      ...bare(producer),
      main: "dist/index.cjs",
      permissions: ["yomni.fs.read", "yomni.fs.write"],
      contributions: ["services", "commands"],
      requiresHost: { "yomni.tasks.start": 1 },
      provides: { [`${producer}.api`]: contract },
      consumes: {
        gate: { contract: "example.task-gate", apiVersion: 1, autoBind: true },
      },
      declarations: { provides: { commands: [read, write] } },
    });
    await writePluginMetadata(root, {
      devDependencies: { "@yomni/plugin-sdk": "0.1.0" },
    });
    await writeFile(
      join(root, "src/index.ts"),
      `
      import { yomni } from "@yomni/plugin-sdk";
      const tasks = new Map(); let writes = 0;
      export const activate = async (host) => ({
        commands: [
          { ...${JSON.stringify(read)}, run: async (_input, request) => ({ sessionId: request.context.sessionId, runId: request.context.runId, projectId: request.context.projectId }) },
          { ...${JSON.stringify(write)}, run: async () => ++writes },
        ],
        services: { "${producer}.api": { ...${JSON.stringify(contract)}, methods: {
          start: { call: async (_input, context) => {
            const task = yomni.tasks.start({ title: "Artifact task", context: { sessionId: context.sessionId, runId: "run", signal: context.signal }, run: async () => {
              await yomni.services.gate.call("wait", {});
              const value = await yomni.command.execute("${read.id}", {});
              let denied = ""; try { await yomni.command.execute("${write.id}", {}); } catch (error) { denied = error.message; }
              return { value, denied, writes, launchClosed: context.signal.aborted };
            } }); tasks.set(task.id, task); return task.id;
          } },
          result: { call: async (input) => tasks.get(input.id).result() },
        } } },
      });
    `,
    );
    const built = await buildPlugin(root);
    const require = createRequire(import.meta.url);
    runtime.add({
      manifest: built.manifest,
      load: async () => require(built.output!),
    });
    runtime.add({
      manifest: {
        ...bare("example.task-gate"),
        provides: {
          "example.task-gate.api": {
            contract: "example.task-gate",
            apiVersion: 1,
          },
        },
      },
      load: async () => ({
        activate: async () => ({
          services: {
            "example.task-gate.api": {
              contract: "example.task-gate",
              apiVersion: 1,
              methods: {
                wait: {
                  call: async () => {
                    entered();
                    await gate;
                    return true;
                  },
                },
              },
            },
          },
        }),
      }),
    });
    runtime.add({
      manifest: {
        ...bare("example.task-caller"),
        permissions: ["yomni.fs.read", "yomni.fs.write"],
        consumes: { tasks: { ...contract, autoBind: true } },
      },
      load: async () => ({
        activate: async (host) => {
          caller = host;
        },
      }),
    });
    await runtime.reconcile(
      new Set([producer, "example.task-gate", "example.task-caller"]),
    );
    expect(runtime.list().map((entry) => entry.error)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    const id = await caller.withCallPolicy!(
      { permissionBudget: ["yomni.fs.read"] },
      () => caller.services!.tasks!.call("start", {}, { sessionId: "session" }),
    );
    await waiting;
    expect(runtime.tasks.snapshot(id as string)).toMatchObject({
      scope: "session",
      binding: { sessionId: "session" },
      status: "running",
    });
    release();
    const result = await caller.services!.tasks!.call(
      "result",
      { id },
      { sessionId: "session" },
    );
    expect(result).toMatchObject({
      value: { sessionId: "session", runId: "run" },
      writes: 0,
      launchClosed: true,
      denied: expect.stringMatching(/exceeds caller permissions/),
    });
  } finally {
    release?.();
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe task artifact fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
