import { expect, it } from "vitest";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RunId, SessionId } from "@yomni/contracts";
import {
  builtSource,
  runOwnerFixture as fixture,
} from "../../../tools/test-fixtures/run-owner-vitest";
import { createExecutorSource } from "@yomni/plugin-sdk/executors";
const selection = {
  profileId: "test-profile",
  model: "example",
  reasoningEffort: "none" as const,
};

it.each([
  { caller: true, provider: true, status: "completed" },
  { caller: false, provider: true, status: "failed" },
  { caller: true, provider: false, status: "failed" },
])(
  "projects API harness tool evidence with caller=$caller and provider=$provider process authority",
  async ({ caller, provider, status }) => {
    const runtimeId = "example.native.runtime";
    const contract = {
      contract: "yomni.agent.runtime",
      apiVersion: 1,
      transport: "reference",
    } as const;
    const h = await fixture({
      broadPermissions: caller,
      sources: [
        {
          manifest: {
            id: "example.native",
            name: "Native evidence",
            version: "1",
            apiVersion: 1,
            main: "test",
            declarations: {},
            permissions: provider ? ["yomni.process.spawn"] : [],
            provides: { [runtimeId]: contract },
          },
          load: async () => ({
            activate: async () => ({
              services: {
                [runtimeId]: {
                  ...contract,
                  methods: {
                    run: {
                      call: async () => {
                        throw new Error("Use stream");
                      },
                      async *stream() {
                        yield {
                          type: "external-tool",
                          id: "one",
                          status: "completed",
                          name: "Read",
                          output: "previous native result",
                        };
                        yield { type: "text-delta", text: "done" };
                        yield { type: "completed" };
                      },
                    },
                  },
                },
              },
            }),
          }),
        },
      ],
    });
    const conversation = await h.workflow.create(undefined);
    const resource = await h.resources.allocate();
    await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
      resourceId: resource.id, path: resource.path,
    });
    await h.client.start({
      sessionId: conversation.id,
      content: "read",
      selection: { ...selection, harness: runtimeId },
    });
    await expect
      .poll(async () => (await h.workflow.get(conversation.id))?.run?.status)
      .toBe(status);
    const saved = await h.workflow.get(conversation.id);
    expect(
      saved?.messages.filter((m) => m.role === "tool").map((m) => m.content),
    ).toEqual(status === "completed" ? ["previous native result"] : []);
  },
);

it("uses the real executor catalog and cancels a running selected agent when its source is disabled", async () => {
  const h = await fixture({
    block: true,
    sources: [
      await builtSource("executors"),
      {
        manifest: {
          id: "example.roles",
          name: "Roles",
          version: "1",
          apiVersion: 1,
          main: "test",
          declarations: {},
          permissions: ["yomni.executors.read"],
          optionalPermissions: ["yomni.executors.read"],
          provides: {
            "example.roles.source": {
              contract: "yomni.executors.source",
              apiVersion: 1,
            },
          },
        },
        load: async () => ({
          activate: async (host) => ({
            services: {
              "example.roles.source": createExecutorSource(host, {
                list: async () => ({
                  title: "Roles",
                  items: [{ id: "helper", name: "Helper", kind: "agent" }],
                }),
                resolve: async () => ({
                  id: "helper",
                  name: "Helper",
                  kind: "agent",
                  revision: "1",
                  modelPolicy: "conversation",
                  role: {
                    id: "helper",
                    name: "Helper",
                    prompt: "Complete the current request",
                    tools: "inherit",
                  },
                }),
              }),
            },
          }),
        }),
      },
    ],
  });
  const conversation = await h.workflow.create(undefined),
    resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  await h.client.start({
    sessionId: conversation.id,
    content: "Use this agent",
    selection,
    executor: { source: "example.roles.source", id: "helper" },
  });
  await h.entered;
  expect((await h.workflow.get(conversation.id))?.executionBinding?.owner).toBe(
    "example.roles",
  );
  h.selected.delete("example.roles");
  await h.runtime.reconcile(h.selected);
  await expect
    .poll(async () => (await h.workflow.get(conversation.id))?.run?.status)
    .toBe("cancelled");
  expect(
    h.runtime.list().find((row) => row.manifest.id === "yomni.runs")?.state,
  ).toBe("active");
});
it("constructs the real run owner and persists complete long input with an unbound reply", async () => {
  const h = await fixture();
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  const content = "hello".repeat(20001);
  const result = await h.client.start({
    sessionId: conversation.id,
    content,
    selection,
  });
  await expect
    .poll(async () =>
      JSON.stringify((await h.workflow.get(conversation.id))?.run),
    )
    .toContain('"status":"completed"');
  const saved = await h.workflow.get(conversation.id);
  expect(saved?.projectId).toBeUndefined();
  expect(saved?.messages.map((message) => message.content)).toEqual([
    content,
    "saved reply",
  ]);
  expect(saved?.run?.runId).toBe(result.runId);
  expect(h.calls).toContain("hooks.beforePrompt");
  expect(h.calls).toContain("lifecycle.runFinished");
  await expect
    .poll(async () => (await h.resources.busy(resource.id)).leases)
    .toBe(0);
});

it("preflights missing required support without executing a run owner", async () => {
  const h = await fixture({ noSupport: true });
  expect(
    h.runtime.list().find((entry) => entry.manifest.id === "yomni.runs")?.state,
  ).toBe("error");
  expect(h.calls).not.toContain("model");
});

it("drains a cancelled real execution and its terminal event before an eager projection disposal", async () => {
  const h = await fixture({ block: true, projection: true });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  await h.client.start({
    sessionId: conversation.id,
    content: "cancel me",
    selection,
  });
  await h.entered;
  await expect
    .poll(() => h.calls.includes("projection.model.text.delta"))
    .toBe(true);
  await h.runtime.close();
  expect(
    h.calls,
    JSON.stringify({
      calls: h.calls,
      errors: h.runtime
        .list()
        .filter((entry) => entry.error)
        .map((entry) => [entry.manifest.id, entry.error]),
    }),
  ).toContain("projection.run.cancelled");
  expect(h.calls.indexOf("projection.run.cancelled")).toBeLessThan(
    h.calls.indexOf("projection.dispose"),
  );
  await expect(h.client.list()).rejects.toThrow();
  const reopened = await fixture({ root: h.root });
  const saved = await reopened.workflow.get(conversation.id);
  expect(saved?.run?.status).toBe("cancelled");
  expect(saved?.messages.at(-1)?.content).toBe("saved reply");
  expect(saved?.inputClosed).toBe(true);
  expect((await reopened.resources.busy(resource.id)).leases).toBe(0);
});

it("reserves a conversation before concurrent starts can execute model code", async () => {
  const h = await fixture();
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  const results = await Promise.allSettled([
    h.client.start({ sessionId: conversation.id, content: "first", selection }),
    h.client.start({
      sessionId: conversation.id,
      content: "second",
      selection,
    }),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  await expect
    .poll(async () => (await h.workflow.get(conversation.id))?.run)
    .toMatchObject({ status: "completed" });
  expect(h.calls.filter((value) => value === "model")).toHaveLength(1);
  expect(
    (await h.workflow.get(conversation.id))?.messages.filter(
      (message) => message.role === "user",
    ),
  ).toHaveLength(1);
});

it("checks real operation scope before writes and filters project queries", async () => {
  const h = await fixture();
  const conversation = await h.workflow.create("project-a");
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, "project-a", {
    resourceId: resource.id,
    path: resource.path,
  });
  const other = h.client.withScope({ projectId: "project-b" });
  await expect(
    other.start({
      projectId: "project-a",
      sessionId: conversation.id,
      content: "cross scope",
      selection,
    }),
  ).rejects.toThrow("bound to this operation");
  expect((await h.workflow.get(conversation.id))?.messages).toEqual([]);
  await h.client.start({
    projectId: "project-a",
    sessionId: conversation.id,
    content: "authorized",
    selection,
  });
  await expect
    .poll(async () => (await h.workflow.get(conversation.id))?.run)
    .toMatchObject({ status: "completed" });
  expect(await other.list()).toEqual([]);
  expect(
    await h.client.withScope({ projectId: "project-a" }).list(),
  ).toHaveLength(1);
  await expect(other.deleteSession(conversation.id)).rejects.toThrow(
    "bound to this operation",
  );
  expect(await h.workflow.get(conversation.id)).not.toBeNull();
});

it("does not turn existing run interaction permission into execution permission", async () => {
  const h = await fixture({ execute: false });
  const conversation = await h.workflow.create(undefined);
  await expect(
    h.client.start({
      sessionId: conversation.id,
      content: "new paid run",
      selection,
    }),
  ).rejects.toThrow("connect the required operation service");
  expect(h.calls).not.toContain("model");
});

it("requires native process authority before CLI selection can create a run", async () => {
  const h = await fixture({ cli: true });
  const conversation = await h.workflow.create(undefined);
  await expect(
    h.client.start({
      sessionId: conversation.id,
      content: "native",
      selection,
      workspaceGuard: "allow",
    }),
  ).rejects.toThrow("Grant native process execution");
  expect((await h.workflow.get(conversation.id))?.messages).toEqual([]);
  expect(h.calls).not.toContain("model");
});

it("preserves a hook denial decision before the prompt is persisted", async () => {
  const h = await fixture({
    denyPrompt: "Review the configured prompt hook and try again",
  });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  await expect(
    h.client.start({
      sessionId: conversation.id,
      content: "blocked",
      selection,
    }),
  ).rejects.toThrow("Review the configured prompt hook");
  expect((await h.workflow.get(conversation.id))?.messages).toEqual([]);
  expect(h.calls).not.toContain("model");
});

it("finishes authorized terminal data outside the inherited tool budget", async () => {
  const h = await fixture({
    block: true,
    projection: true,
    broadPermissions: true,
  });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  const permissionBudget = h.consumerPermissions.filter(
    (permission) => permission !== "yomni.process.spawn",
  );
  await h.consumer.withCallPolicy!({ permissionBudget }, () =>
    h.client.start({
      sessionId: conversation.id,
      content: "restricted",
      selection,
    }),
  );
  await expect
    .poll(() => h.calls.includes("projection.model.text.delta"))
    .toBe(true);
  await h.runtime.close();
  expect(h.calls).toContain("projection.run.cancelled");
  expect(h.completionBudgets).toHaveLength(1);
  expect(h.completionBudgets[0]).toBeUndefined();
  const reopened = await fixture({ root: h.root });
  expect((await reopened.workflow.get(conversation.id))?.run?.status).toBe(
    "cancelled",
  );
});

it("cannot revive a deleted conversation when an old running stream settles", async () => {
  const h = await fixture({ block: true });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  await h.client.start({
    sessionId: conversation.id,
    content: "delete while running",
    selection,
  });
  await expect
    .poll(async () => (await h.client.list())[0]?.content)
    .toBe("saved reply");
  await h.client.deleteSession(conversation.id);
  await expect.poll(() => h.client.isSessionBusy(conversation.id)).toBe(false);
  expect(await h.workflow.get(conversation.id)).toBeNull();
  expect(await h.state.get(conversation.id)).toBeNull();
  expect((await h.resources.busy(resource.id)).leases).toBe(0);
  await h.runtime.close();
  const reopened = await fixture({ root: h.root });
  expect(await reopened.workflow.get(conversation.id)).toBeNull();
  expect(await reopened.state.get(conversation.id)).toBeNull();
  await expect(
    reopened.client.start({
      sessionId: conversation.id,
      content: "late old output",
      selection,
      workspaceResource: resource.id,
    }),
  ).rejects.toThrow("unavailable");
});

it("reports cleanup failures without changing a durably completed run or skipping other cleanup", async () => {
  const h = await fixture({ failToolsClose: true, projection: true });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  await h.client.start({
    sessionId: conversation.id,
    content: "finish",
    selection,
  });
  await expect.poll(() => h.client.isSessionBusy(conversation.id)).toBe(false);
  expect((await h.workflow.get(conversation.id))?.run?.status).toBe(
    "completed",
  );
  expect(h.calls).toContain("changes.dispose");
  expect(h.calls).not.toContain("projection.run.failed");
  await h.runtime.close();
  expect(
    h.runtime.list().find((entry) => entry.manifest.id === "yomni.runs")?.error,
  ).toContain("Plugin cleanup failed");
  expect(h.calls).toContain("projection.dispose");
});

it("cancels an admitted start still awaiting a hook before graph shutdown can commit a new run", async () => {
  const h = await fixture({ blockBeforePrompt: true });
  const conversation = await h.workflow.create(undefined);
  const resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  const starting = h.client
    .start({ sessionId: conversation.id, content: "not committed", selection })
    .then(
      () => "started",
      () => "cancelled",
    );
  await expect.poll(() => h.calls.includes("hooks.beforePrompt")).toBe(true);
  await h.runtime.close();
  expect(await starting).toBe("cancelled");
  expect(h.calls).not.toContain("model");
  const reopened = await fixture({ root: h.root });
  expect(await reopened.workflow.get(conversation.id)).toBeNull();
  expect((await reopened.state.get(conversation.id))?.data.run).toBeUndefined();
});

it("prepares an unbound task through standard scheduling without a project or Git provider", async () => {
  const h = await fixture();
  const options = await h.scheduling.options();
  expect(options.isolatedWorkspaces).toBe(false);
  const target = await h.scheduling.target(undefined, "", selection);
  const prepared = await h.scheduling.prepare(target, "Background task", true, {
    owner: "forged.owner",
    taskId: "task",
    workbenchId: "board",
  });
  const saved = await h.workflow.get(
    prepared.sessionId as import("@yomni/contracts").SessionId,
  );
  expect(saved?.projectId).toBeUndefined();
  expect(saved?.scheduledSource?.owner).toBe("test.consumer");
  expect(saved?.workspaceBinding?.resourceId).toBe(prepared.workspaceResource);
  await h.scheduling.start(
    prepared,
    "Run without projects",
    new AbortController().signal,
  );
  await expect
    .poll(async () => (await h.workflow.get(saved!.id))?.run?.status, {
      timeout: 5000,
    })
    .toBe("completed");
  await expect(
    h.scheduling.prepare(target, "Isolated", true, {
      taskId: "isolated",
      workbenchId: "board",
      workspace: "git-worktree",
      checkout: "branch",
    }),
  ).rejects.toThrow("registered repository");
});

async function taskRepository(h: Awaited<ReturnType<typeof fixture>>) {
  const path = join(h.root, "repository");
  await mkdir(path);
  await writeFile(join(path, "base.txt"), "base\n");
  const git = async (...args: string[]) =>
    (
      await promisify(execFile)("git", ["-C", path, ...args], {
        windowsHide: true,
      })
    ).stdout.trim();
  await git("init");
  await git("config", "user.email", "test@example.invalid");
  await git("config", "user.name", "Test");
  await git("add", ".");
  await git("commit", "-m", "base");
  return h.resources.register({ path });
}

it("reuses one resource-backed task worktree across fresh conversations and retains its branch on archive", async () => {
  const h = await fixture({ worktrees: true });
  const repository = await taskRepository(h);
  const target = await h.scheduling.target(
    undefined,
    "",
    selection,
    undefined,
    repository.id,
  );
  expect(
    (await h.scheduling.options(undefined, repository.id)).isolatedWorkspaces,
  ).toBe(true);
  const source = {
    taskId: "task",
    workbenchId: "board",
    workspace: "git-worktree" as const,
    checkout: "detached" as const,
  };
  const first = await h.scheduling.prepare(
    target,
    "Implementation",
    true,
    source,
  );
  const second = await h.scheduling.prepare(first, "Review", true, source);
  expect(first.sessionId).not.toBe(second.sessionId);
  expect(first.workspaceResource).toBe(second.workspaceResource);
  const workspace = await h.scheduling.workspace(first);
  expect(workspace?.resourceId).toBe(first.workspaceResource);
  expect(workspace?.worktreeId).toBeTruthy();
  await expect(
    h.scheduling.prepare(target, "Foreign board", true, {
      ...source,
      workbenchId: "other",
    }),
  ).rejects.toThrow("another workbench");
  const retained = await h.scheduling.createWorkspaceBranch(
    second,
    "retain-task",
  );
  expect(retained.branch).toBe("retain-task");
  expect(await h.scheduling.archiveWorkspace(first)).toEqual({
    branch: "retain-task",
  });
  expect((await h.scheduling.workspace(second))?.released).toBe(true);
  await expect(
    h.scheduling.start(first, "Stale task", new AbortController().signal),
  ).rejects.toThrow("released");
  await expect(
    h.scheduling.prepare(target, "Revive", true, source),
  ).rejects.toThrow("released");
});

it("rejects task workspace changes while another conversation in the task is running and preserves dirty files", async () => {
  const h = await fixture({ worktrees: true, block: true });
  const repository = await taskRepository(h),
    target = await h.scheduling.target(
      undefined,
      "",
      selection,
      undefined,
      repository.id,
    );
  const source = {
    taskId: "task",
    workbenchId: "board",
    workspace: "git-worktree" as const,
    checkout: "branch" as const,
  };
  const first = await h.scheduling.prepare(target, "First", true, source),
    second = await h.scheduling.prepare(target, "Second", true, source);
  const run = await h.scheduling.start(
    first,
    "hold",
    new AbortController().signal,
  );
  await h.entered;
  await expect(h.scheduling.archiveWorkspace(second)).rejects.toThrow(
    "Stop every task run",
  );
  await expect(
    h.scheduling.createWorkspaceBranch(second, "new-branch"),
  ).rejects.toThrow("Stop every task run");
  await h.client.cancel(run.runId);
  await expect
    .poll(
      async () =>
        (
          await h.workflow.get(
            first.sessionId as import("@yomni/contracts").SessionId,
          )
        )?.run?.status,
    )
    .toBe("cancelled");
  const workspace = await h.scheduling.workspace(first);
  await writeFile(join(workspace!.path, "keep.txt"), "preserve me");
  await expect(h.scheduling.archiveWorkspace(second)).rejects.toThrow(
    "local or ignored files",
  );
  expect(await readFile(join(workspace!.path, "keep.txt"), "utf8")).toBe(
    "preserve me",
  );
  expect((await h.scheduling.workspace(first))?.released).toBeUndefined();
});

it("takes admission before a slow public profile lookup can run twice", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  let calls = 0;
  const h = await fixture({
    profileGate: gate,
    onProfile: () => {
      calls++;
      entered();
    },
  });
  const conversation = await h.workflow.create(undefined),
    resource = await h.resources.allocate();
  await h.workflow.setWorkspaceBinding(conversation.id, undefined, {
    resourceId: resource.id,
    path: resource.path,
  });
  const input = { sessionId: conversation.id, content: "first", selection };
  const first = h.client.start(input);
  await started;
  try {
    await expect(h.client.start(input)).rejects.toThrow(/启动|starting/);
    expect(calls).toBe(1);
  } finally {
    release();
  }
  await first;
  await expect
    .poll(async () => (await h.workflow.get(conversation.id))?.run?.status, {
      timeout: 5000,
    })
    .toBe("completed");
});
