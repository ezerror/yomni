import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { simpleGit } from "simple-git";
import { buildPlugin } from "@yomni/plugin-build";
import { parsePluginPackage, PluginRuntime } from "@yomni/plugin-host";
import type { ServiceHandle, ToolContext } from "@yomni/contracts";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";
import { activate } from "../src/index";
import { WorktreeManager } from "../src/worktrees";
import type { WorktreeProgress } from "../shared/worktree-progress";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { AgentToolsClient } from "@yomni/plugin-sdk/agent-tools";
import { AgentSupportClient } from "@yomni/plugin-sdk/agent-support";

const require = createRequire(import.meta.url);
let built: ReturnType<typeof buildPlugin> | undefined;
const domainPackages = new Map<
  string,
  Awaited<ReturnType<typeof buildPlugin>>
>();
async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "yomni-worktree-resources-"));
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
  let executor:
    | Awaited<ReturnType<AgentToolsClient["openExecutor"]>>
    | undefined;
  t.after(async () => {
    await executor?.close();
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
  for (const name of ["agent-tools", "agent-support"]) {
    const packaged =
      domainPackages.get(name) ??
      (await buildPlugin(
        fileURLToPath(new URL(`../../${name}/`, import.meta.url)),
      ));
    domainPackages.set(name, packaged);
    runtime.add({
      manifest: packaged.manifest,
      load: async () => {
        delete require.cache[require.resolve(packaged.output!)];
        return require(packaged.output!);
      },
    });
  }
  const permissionIds = ["yomni.app-workspaces.read", "yomni.app-workspaces.write"];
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
      id: "yomni.app-workspaces",
      name: "Binding workflow fixture",
      apiVersion: 1,
      version: "1.0.0",
      main: "bindings.js",
      permissions: permissionIds,
      contributions: ["permissions"],
      declarations: { provides: { permissions } },
      provides: {
        "yomni.app-workspaces.bindings": {
          contract: "yomni.conversations.workspaces",
          apiVersion: 1,
        },
      },
    },
    load: async () => ({
      activate: async () => ({
        permissions,
        services: {
          "yomni.app-workspaces.bindings": {
            contract: "yomni.conversations.workspaces",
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
  const composerOwner = "yomni.app-conversations";
  const slots = [
    {
      id: "yomni.app-conversations.composer-environment",
      version: 1,
      kind: { id: "yomni.ui.renderer", version: 1 },
      presentation: "composer.environment",
    },
  ] as const;
  runtime.add({
    manifest: {
      id: composerOwner,
      name: "Composer environment fixture",
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      permissions: [],
      contributions: ["slots"],
      declarations: { provides: { slots } },
    },
    load: async () => ({ activate: async () => ({ slots }) }),
  });
  runtime.add({
    manifest: worktrees,
    load: async () => ({
      activate: async (context) => {
        worktreeHandles = context.services!;
        contribution = (await activate(context))!;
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
        "yomni.workspace-resources.manage",
        "yomni.workspace-resources.use",
        "yomni.agent-tools.execute",
        "yomni.agent-tools.manage",
        "yomni.agent-support.manage",
        "yomni.fs.read",
        "yomni.fs.write",
        "yomni.process.spawn",
        "yomni.storage.read",
        "yomni.storage.write",
      ],
      consumes: {
        tools: {
          contract: "yomni.agent-tools.execution",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        toolsManagement: {
          contract: "yomni.agent-tools.management",
          apiVersion: 1,
          autoBind: true,
        },
        preparation: {
          contract: "yomni.agent-support.workspace-preparation",
          apiVersion: 1,
          autoBind: true,
        },
        resources: {
          contract: "yomni.workspaces.resources",
          apiVersion: 1,
          autoBind: true,
        },
        leases: {
          contract: "yomni.workspaces.leases",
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
      "yomni.app-workspaces",
      "yomni.agent-tools",
      "yomni.agent-support",
      worktrees.id,
      composerOwner,
      worker,
    ]),
  );
  assert.equal(
    runtime.available(worktrees.id),
    true,
    JSON.stringify(
      runtime.list().map((entry) => ({
        id: entry.manifest.id,
        state: entry.state,
        error: entry.error,
      })),
    ),
  );
  assert.equal(worktreeHandles.workspaceLeases, undefined);
  assert.equal(
    worktrees.permissions.includes("yomni.workspace-resources.use"),
    true,
  );
  const resources = new WorkspaceResourceClient(
    workerHandles.resources!,
    workerHandles.leases!,
  );
  const context: ToolContext = {
    projectId: "project",
    sessionId: "session",
    runId: "run",
    workspacePath: repo,
    signal: new AbortController().signal,
  };
  const tools = new AgentToolsClient({
    execution: workerHandles.tools!,
    management: workerHandles.toolsManagement!,
  });
  await tools.setApprovalMode("full");
  executor = await tools.openExecutor(context);
  const activeExecutor = executor;
  let callId = 0;
  const tool = async (action: string, input: unknown) => {
    const value = JSON.parse(
      await activeExecutor.execute(
        {
          id: `call-${++callId}`,
          name: `worktrees_${action}`,
          input: input as Record<string, unknown>,
        },
        context,
      ),
    );
    if (value && typeof value === "object" && "error" in value)
      throw new Error(value.message ?? value.error);
    return value;
  };
  const command = (name: string, input: unknown, scope = context) => {
    const id = `yomni.worktrees.project.${name}`;
    return runtime.commands.executeBound(
      worktrees.id,
      id,
      input,
      scope,
      {
        id: "yomni.worktrees.project",
        sessionId: scope.sessionId,
        projectId: scope.projectId!,
        locale: "en",
      },
      [id],
    );
  };
  const preparation = new AgentSupportClient(
    { workspace: workerHandles.preparation! },
    { projectId: context.projectId!, sessionId: context.sessionId },
  );
  return {
    root,
    repo,
    runtime,
    resources,
    tool,
    command,
    context,
    tools: () => activeExecutor.catalog(),
    planRemote: async () => {
      const { signal: _signal, ...request } = context;
      return preparation.workspacePlan({
        ...request,
        workspacePath: "ssh://linux/home/qa/Project%20One",
      });
    },
    prepare: async () => {
      const { signal: _signal, ...request } = context;
      const plan = await preparation.workspacePlan(request);
      assert.ok(plan);
      let result: { resourceId: string; path: string } | undefined;
      for await (const item of preparation.prepareWorkspace(plan.id, request))
        if (item.type === "result") result = item;
      assert.ok(result);
      return result;
    },
    contribution: () => contribution!,
    bound: () => bound,
    setPrepare: (value: () => Promise<void>) => {
      prepare = value;
    },
  };
}

test("the registered environment accepts a startup request with no project or workspace", async (t) => {
  const host = await fixture(t);
  const view = await host.runtime.ui.request(
    { id: "yomni.worktrees.environment", sessionId: "", locale: "en" },
    { sessionId: "", runId: "startup", signal: new AbortController().signal },
  );
  assert.equal(view.title, "Execution environment");
  assert.equal(view.badge, "此计算机");
  assert.equal(view.children.length, 1);
  const toggle = view.children[0];
  assert.equal(toggle?.type, "toggle");
  if (toggle?.type !== "toggle") assert.fail("Expected worktree toggle");
  assert.equal(toggle.checked, false);
  assert.equal(toggle.disabled, true);
});

test("worktree creation, scanning, selection and preparation use the same registry identity", async (t) => {
  const host = await fixture(t);
  assert.equal(
    host.tools().filter((tool) => tool.id.startsWith("worktrees_")).length,
    5,
  );
  const entry = host
    .contribution()
    .slotContributions?.find(
      (slot) => slot.id === "yomni.worktrees.project-entry",
    );
  assert.deepEqual(entry?.commands, [
    "yomni.worktrees.project.load",
    "yomni.worktrees.project.select",
    "yomni.worktrees.project.progress.update",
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
  assert.equal(await host.planRemote(), undefined);
  const prepared = await host.prepare();
  assert.equal(
    (await host.resources.resolve(prepared.resourceId)).path,
    prepared.path,
  );
  assert.notEqual(prepared.resourceId, created.resourceId);
});

test("project progress persists for the managed instance and can be cleared without affecting a second project", async (t) => {
  const host = await fixture(t);
  const create = () =>
    host.tool("create", {
      name: "Milestone",
      ref: "HEAD",
      mode: "full",
    }) as Promise<{ id: string; path: string }>;
  const otherProject = {
    ...host.context,
    projectId: "other-project",
    sessionId: "other-session",
  };
  const created = await create();
  const load = async (id: string, scope = host.context) => {
    const list = (await host.command("load", {}, scope)) as {
      entries: {
        id: string;
        path: string;
        managed: boolean;
        progress?: WorktreeProgress;
      }[];
    };
    return list.entries.find((entry) => entry.id === id)?.progress;
  };
  const update = (
    id: string,
    progress: WorktreeProgress,
    scope = host.context,
  ) => host.command("progress.update", { id, ...progress }, scope);
  const empty: WorktreeProgress = { status: "todo", note: "" };
  assert.deepEqual(await load(created.id), empty);

  const review: WorktreeProgress = {
    status: "in-review",
    note: "Check the fixtures",
  };
  assert.deepEqual(
    await update(created.id, { ...review, note: ` ${review.note} ` }),
    review,
  );
  assert.deepEqual(await load(created.id, otherProject), empty);
  const second: WorktreeProgress = {
    status: "in-progress",
    note: "Second project",
  };
  await update(created.id, second, otherProject);
  assert.deepEqual(await load(created.id), review);

  const storage = join(host.root, "storage", "yomni.worktrees");
  const reopened = new WorktreeManager(
    storage,
    join(storage, "interactive-worktrees"),
  );
  const reloaded = await reopened.list(
    host.repo,
    undefined,
    host.context.projectId,
  );
  assert.deepEqual(
    reloaded.entries.find((entry) => entry.id === created.id)?.progress,
    review,
  );

  const complete: WorktreeProgress = { status: "completed", note: "" };
  assert.deepEqual(await update(created.id, complete), complete);
  assert.deepEqual(await load(created.id), complete);
  assert.deepEqual(await load(created.id, otherProject), second);
  await assert.rejects(
    host.command("progress.update", {
      id: created.id,
      status: "paused",
      note: "",
    }),
  );
  await assert.rejects(
    update(created.id, { status: "todo", note: "a".repeat(501) }),
  );

  const externalPath = join(host.root, "external");
  await simpleGit(host.repo).raw([
    "worktree",
    "add",
    "--detach",
    externalPath,
    "HEAD",
  ]);
  const confirmed = await reopened.list(
    host.repo,
    undefined,
    host.context.projectId,
  );
  assert.equal(
    confirmed.entries.find((entry) => resolve(entry.path) === externalPath)
      ?.managed,
    false,
  );
  assert.equal(
    confirmed.entries.some((entry) => !entry.managed && entry.progress),
    false,
  );
  await assert.rejects(
    reopened.updateProgress(
      host.repo,
      host.context.projectId!,
      confirmed.entries.find((entry) => !entry.primary && !entry.managed)!.id,
      review,
    ),
  );

  await host.tool("remove", { id: created.id });
  await assert.rejects(update(created.id, review));
  await simpleGit(host.repo).raw([
    "worktree",
    "add",
    "--detach",
    created.path,
    "HEAD",
  ]);
  const reused = await reopened.list(
    host.repo,
    undefined,
    host.context.projectId,
  );
  const reusedEntry = reused.entries.find(
    (entry) => resolve(entry.path) === resolve(created.path),
  );
  assert.equal(reusedEntry?.managed, false);
  assert.equal(reusedEntry?.progress, undefined);
  const replacement = await create();
  assert.notEqual(replacement.id, created.id);
  assert.deepEqual(await load(replacement.id), empty);
  assert.deepEqual(await load(replacement.id, otherProject), empty);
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
