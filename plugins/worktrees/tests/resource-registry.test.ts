import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { simpleGit } from "simple-git";
import { buildPlugin } from "@anypal/plugin-build";
import { parsePluginPackage, PluginRuntime } from "@anypal/plugin-host";
import type { ServiceHandle, ToolContext } from "@anypal/contracts";
import { WorkspaceResourceClient } from "@anypal/plugin-sdk/workspace-resources";
import { activate } from "../src/index";
import pkg from "../package.json";
import declaration from "../pal-manifest.json";

const require = createRequire(import.meta.url);
let built: ReturnType<typeof buildPlugin> | undefined;
async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pal-worktree-resources-"));
  const repo = join(root, "repo");
  await mkdir(repo);
  await writeFile(join(repo, "base.txt"), "base\n");
  const git = simpleGit(repo);
  await git.init();
  await git.addConfig("core.autocrlf", "false");
  await git.addConfig("user.name", "Test");
  await git.addConfig("user.email", "test@example.invalid");
  await git.add(".");
  await git.commit("fixture");
  const workspace = await (built ??= buildPlugin(
    fileURLToPath(new URL("../../workspaces/", import.meta.url)),
  ));
  const runtime = new PluginRuntime(
    [{ contributionKeys: ["tools"] }],
    () => true,
    async (id) => join(root, "storage", id),
  );
  t.after(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({
    manifest: workspace.manifest,
    load: async () => {
      delete require.cache[require.resolve(workspace.output!)];
      return require(workspace.output!);
    },
  });
  const permissionIds = ["pal.app-workspaces.read", "pal.app-workspaces.write"];
  const permissions = permissionIds.map((id) => ({
    id,
    title: id,
    description: id,
    scope: "global" as const,
  }));
  let bound: { resourceId: string; path: string } | undefined;
  let prepare: () => Promise<void> = async () => {};
  runtime.add({
    manifest: {
      id: "pal.app-workspaces",
      name: "Binding workflow fixture",
      apiVersion: 1,
      version: "1.0.0",
      main: "bindings.js",
      permissions: permissionIds,
      contributions: ["permissions"],
      declarations: { provides: { permissions } },
      provides: {
        "pal.app-workspaces.bindings": {
          contract: "pal.conversations.workspaces",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions,
        services: {
          "pal.app-workspaces.bindings": {
            contract: "pal.conversations.workspaces",
            apiVersion: 1,
            methods: {
              snapshot: {
                requiredPermissions: permissionIds,
                call: async () => ({
                  usage: [],
                  ...(bound ? { current: bound } : {}),
                }),
              },
              bind: {
                requiredPermissions: permissionIds,
                call: async (input) => {
                  bound = (input as { resource: typeof bound }).resource;
                },
              },
              prepareRemoval: {
                requiredPermissions: permissionIds,
                call: async () => prepare(),
              },
              finishRemoval: {
                requiredPermissions: permissionIds,
                call: async () => {},
              },
              cancelRemoval: {
                requiredPermissions: permissionIds,
                call: async () => {},
              },
            },
          },
        },
      }),
    }),
  });
  let contribution:
    | NonNullable<Awaited<ReturnType<typeof activate>>>
    | undefined;
  let worktreeHandles: Readonly<Record<string, ServiceHandle>> = {};
  const worktrees = parsePluginPackage(pkg, declaration).manifest;
  runtime.add({
    manifest: worktrees,
    load: async () => ({
      activate: async (context) => {
        worktreeHandles = context.services!;
        contribution = (await activate({ ...context, userDataPath: root }))!;
        return contribution;
      },
    }),
  });
  let workerHandles: Readonly<Record<string, ServiceHandle>> = {};
  const worker = "example.worker";
  runtime.add({
    manifest: {
      id: worker,
      name: "Worker",
      apiVersion: 1,
      version: "1.0.0",
      main: "worker.js",
      declarations: {},
      permissions: [
        "pal.workspace-resources.manage",
        "pal.workspace-resources.use",
      ],
      consumes: {
        resources: {
          contract: "pal.workspaces.resources",
          apiVersion: 1,
          autoBind: true,
        },
        leases: {
          contract: "pal.workspaces.leases",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    },
    load: async () => ({
      activate: async (context) => {
        workerHandles = context.services!;
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      workspace.manifest.id,
      "pal.app-workspaces",
      worktrees.id,
      worker,
    ]),
  );
  assert.equal(
    runtime.available(worktrees.id),
    true,
    JSON.stringify(
      runtime
        .list()
        .map((entry) => ({
          id: entry.manifest.id,
          state: entry.state,
          error: entry.error,
        })),
    ),
  );
  assert.equal(worktreeHandles.workspaceLeases, undefined);
  assert.equal(
    worktrees.permissions.includes("pal.workspace-resources.use"),
    false,
  );
  const resources = new WorkspaceResourceClient(
    workerHandles.resources!,
    workerHandles.leases!,
  );
  const context: ToolContext = {
    projectId: "project",
    sessionId: "session",
    workspacePath: repo,
    signal: new AbortController().signal,
  };
  const tool = (action: string, input: unknown) =>
    contribution!
      .tools!.find((tool) => tool.definition.id === `worktrees_${action}`)!
      .execute(input, context);
  const command = (name: string, input: unknown) =>
    contribution!
      .commands!.find(
        (command) => command.id === `pal.worktrees.project.${name}`,
      )!
      .run(input, { context });
  return {
    root,
    repo,
    runtime,
    resources,
    tool,
    command,
    context,
    contribution: () => contribution!,
    bound: () => bound,
    setPrepare: (value: () => Promise<void>) => {
      prepare = value;
    },
  };
}

test("worktree creation, scanning, selection and preparation use the same registry identity", async (t) => {
  const host = await fixture(t);
  assert.equal(host.contribution().tools!.length, 5);
  assert.deepEqual(host.contribution().slotContributions![0]!.commands, [
    "pal.worktrees.project.load",
    "pal.worktrees.project.select",
  ]);
  const created = (await host.tool("create", {
    name: "Managed",
    ref: "HEAD",
    mode: "full",
  })) as { id: string; resourceId: string; path: string };
  assert.notEqual(created.resourceId, created.id);
  assert.equal(
    (await host.resources.resolve(created.resourceId)).path,
    created.path,
  );
  const listed = (await host.tool("list", {})) as {
    entries: { id: string; resourceId: string; path: string }[];
  };
  assert.equal(
    listed.entries.find((entry) => entry.id === created.id)!.resourceId,
    created.resourceId,
  );
  const rescanned = (await host.tool("list", {})) as typeof listed;
  assert.deepEqual(
    rescanned.entries.map((entry) => entry.resourceId),
    listed.entries.map((entry) => entry.resourceId),
  );
  await host.command("select", { id: created.id });
  assert.deepEqual(host.bound(), {
    resourceId: created.resourceId,
    path: created.path,
  });
  const projection = (await host.command("load", {})) as {
    current: string;
    entries: typeof listed.entries;
  };
  assert.equal(projection.current, created.resourceId);
  await host.command("select", { id: "new" });
  const prepared = (await host
    .contribution()
    .composer![0]!.workspacePreparation!.prepare(
      host.context,
      async () => {},
    )) as { resourceId: string; path: string };
  assert.equal(
    (await host.resources.resolve(prepared.resourceId)).path,
    prepared.path,
  );
  assert.notEqual(prepared.resourceId, created.resourceId);
});

test("a real busy lease prevents deletion; a failed Git removal releases the fence without changing identity", async (t) => {
  const host = await fixture(t);
  const created = (await host.tool("create", {
    name: "Protected",
    ref: "HEAD",
    mode: "full",
  })) as { id: string; resourceId: string; path: string };
  const lease = await host.resources.acquire(created.resourceId);
  await assert.rejects(host.tool("remove", { id: created.id }));
  assert.equal(
    await readFile(join(created.path, "base.txt"), "utf8"),
    "base\n",
  );
  lease.release();
  await writeFile(join(created.path, "precious.txt"), "user data");
  await assert.rejects(host.tool("remove", { id: created.id }));
  assert.equal(
    (await host.resources.resolve(created.resourceId)).id,
    created.resourceId,
  );
  const next = await host.resources.acquire(created.resourceId);
  assert.equal(
    await readFile(join(created.path, "precious.txt"), "utf8"),
    "user data",
  );
  next.release();
});

test("the removal fence blocks another caller while the binding workflow is still preparing", async (t) => {
  const host = await fixture(t);
  const created = (await host.tool("create", {
    name: "Racing",
    ref: "HEAD",
    mode: "full",
  })) as { id: string; resourceId: string; path: string };
  let release!: () => void;
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  host.setPrepare(async () => {
    enter();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const removing = host.tool("remove", { id: created.id });
  await entered;
  await assert.rejects(host.resources.acquire(created.resourceId), {
    code: "BUSY",
  });
  release();
  await removing;
  await assert.rejects(host.resources.resolve(created.resourceId), {
    code: "NOT_FOUND",
  });
  await assert.rejects(readFile(join(created.path, "base.txt")), {
    code: "ENOENT",
  });
});
