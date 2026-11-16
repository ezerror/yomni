import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Conversation, PluginContext, SessionId } from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import {
  ConversationWorkspaceClient,
  WORKSPACE_BINDING_CONTRACT,
} from "@yomni/plugin-sdk/workspace-bindings";
import {
  WorkspaceResourceClient,
  WORKSPACE_RESOURCES_CONTRACT,
} from "@yomni/plugin-sdk/workspace-resources";
import { conversationOwner } from "./fixtures/conversation-owner";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { uiFramesSource } from "../src/main/platform/ui-frames-source";

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture(seed: readonly Conversation[] = []) {
  let terminalSession: string | undefined;
  const contexts = new Map<string, PluginContext>();
  const consumer = (id: string) => ({
    manifest: parsePluginManifest({
      id,
      name: id,
      version: "1.0.0",
      apiVersion: 1,
      main: "test",
      declarations: {},
      permissions: [
        "yomni.app-workspaces.read",
        "yomni.app-workspaces.write",
        "yomni.workspace-resources.manage",
        "yomni.workspace-resources.use",
      ],
      consumes: {
        bindings: { ...WORKSPACE_BINDING_CONTRACT, autoBind: true },
        resources: { ...WORKSPACE_RESOURCES_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host: PluginContext) => {
        contexts.set(id, host);
      },
    }),
  });
  const owner = await conversationOwner({
    seed,
    sources: [
      await localPluginSource(resolve("../../plugins/workspaces")),
      await localPluginSource(resolve("../../plugins/conversation-workspaces")),
      uiFramesSource({
        snapshot: async () => {
          throw new Error("No view used");
        },
        action: async () => {
          throw new Error("No view used");
        },
        nativeBindings: () =>
          terminalSession
            ? [
                {
                  owner: "example.terminal",
                  capability: "terminal",
                  sessionId: terminalSession,
                },
              ]
            : [],
      }),
      consumer("example.workspace"),
      consumer("another.plugin"),
    ],
  });
  const handle = contexts.get("example.workspace")!.services!.bindings!;
  return {
    ...owner,
    bindings: new ConversationWorkspaceClient(handle),
    handle,
    other: contexts.get("another.plugin")!.services!.bindings!,
    resources: new WorkspaceResourceClient(
      contexts.get("example.workspace")!.services!.resources!,
    ),
    nativeBusy: (sessionId?: string) => {
      terminalSession = sessionId;
    },
  };
}

it("captures any provider's ordinary directory in child runs and keeps it when the parent binding changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-generic-child-workspace-"));
  temporary.push(root);
  const first = join(root, "first"),
    second = join(root, "second");
  await Promise.all([mkdir(first), mkdir(second)]);
  const owner = await fixture();
  const a = await owner.resources.register({ path: first }),
    b = await owner.resources.register({ path: second });
  const { sessionId } = await owner.bindings.createConversation("project", {
    resourceId: a.id,
    path: first,
  });
  await owner.domainClient.update(sessionId as SessionId, { hidden: true });
  const child = await owner.domainClient.createDelegate(
    "project",
    {
      parentSessionId: sessionId as SessionId,
      parentRunId: randomUUID() as never,
      delegationId: "delegation",
      agentId: "reader",
      agentName: "Reader",
      owner: "unrelated.provider",
    } as never,
    {
      prompt: "Read",
      toolIds: [],
      selection: {
        profileId: "api",
        model: "model",
        reasoningEffort: "medium",
      },
      limits: {},
    },
  );
  expect(child.workspaceBinding).toEqual({ resourceId: a.id, path: first });
  expect(child.hidden).toBe(true);
  await owner.bindings.bind("project", sessionId, {
    resourceId: b.id,
    path: second,
  });
  expect(
    await owner.bindings.context({ projectId: "project", sessionId: child.id }),
  ).toMatchObject({ source: "resource", path: first });
  expect(
    (await owner.bindings.snapshot("project", [first], child.id)).current,
  ).toEqual({ resourceId: a.id, path: first });
  const record = (await owner.records.get({ id: child.id }))!;
  const workflow = record.preferences.references?.workflow as Record<
    string,
    import("@yomni/contracts/conversation-records").ConversationRecordJson
  >;
  const { workspaceBinding: _ownBinding, ...withoutOwnBinding } = workflow;
  await owner.records.commit({
    id: child.id,
    expectedRevision: record.revision,
    patch: {
      preferences: {
        ...record.preferences,
        references: {
          ...record.preferences.references,
          workflow: withoutOwnBinding,
        },
      },
    },
  });
  expect(
    await owner.bindings.context({ projectId: "project", sessionId: child.id }),
  ).toMatchObject({ path: second });
  expect(
    (await owner.domainClient.get(sessionId as SessionId))?.workspaceBinding,
  ).toEqual({ resourceId: b.id, path: second });
});

it("binds a provider-owned directory and protects occupied conversations without registering Git resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-workspace-binding-"));
  temporary.push(root);
  const checkout = join(root, "checkout");
  await mkdir(checkout);
  const sessionId = "815701af-5b87-4d4e-a2bb-3596f386c115" as SessionId;
  const owner = await fixture([
    {
      id: sessionId,
      projectId: "project",
      title: "Work",
      createdAt: "2026-10-25T00:00:00Z",
      updatedAt: "2026-10-25T00:00:00Z",
      messages: [],
    },
  ]);
  const registered = await owner.resources.register({ path: checkout });
  const resource = { resourceId: registered.id, path: checkout };
  await owner.bindings.bind("project", sessionId, resource);
  expect(
    await owner.bindings.context({ projectId: "project", sessionId }),
  ).toMatchObject({ source: "resource", path: checkout });
  expect(
    await owner.bindings.snapshot("project", [checkout], sessionId),
  ).toMatchObject({
    current: resource,
    usage: [{ sessions: [sessionId], busy: false }],
  });
  await expect(
    owner.handle.call("prepareRemoval", {
      projectId: "project",
      path: checkout,
    }),
  ).rejects.toThrow(/Move conversations/);
  await owner.runs.commit({
    sessionId,
    expectedRevision: 0,
    data: {
      run: {
        version: 1,
        runId: randomUUID() as never,
        status: "running",
        phase: "model",
        startedAt: "2026-10-25T00:00:00Z",
        updatedAt: "2026-10-25T00:00:00Z",
      },
      pendingInputs: [],
      pendingObservations: [],
    },
  });
  await expect(owner.bindings.bind("project", sessionId)).rejects.toThrow(
    /当前任务结束/,
  );
  const active = (await owner.runs.get(sessionId))!;
  await owner.runs.commit({
    sessionId,
    expectedRevision: active.revision,
    data: { pendingInputs: [], pendingObservations: [] },
  });
  owner.nativeBusy(sessionId);
  await expect(owner.bindings.bind("project", sessionId)).rejects.toThrow(
    /Close this conversation/,
  );
  owner.nativeBusy();
  await owner.bindings.bind("project", sessionId);
  await owner.handle.call("prepareRemoval", {
    projectId: "project",
    path: checkout,
  });
  await expect(
    owner.bindings.bind("project", sessionId, resource),
  ).rejects.toThrow(/removal is in progress/);
  await expect(
    owner.other.call("finishRemoval", { projectId: "project", path: checkout }),
  ).rejects.toThrow(/removal changed/);
  await owner.handle.call("finishRemoval", {
    projectId: "project",
    path: checkout,
  });
  expect(
    (await owner.bindings.snapshot("project", [checkout])).usage[0]?.sessions,
  ).toEqual([]);
});
