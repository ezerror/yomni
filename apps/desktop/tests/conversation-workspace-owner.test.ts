import { expect, it } from "vitest";
import { join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import type { PluginContext } from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import {
  ConversationWorkspaceClient,
  WORKSPACE_BINDING_CONTRACT,
} from "@yomni/plugin-sdk/workspace-bindings";
import {
  WorkspaceResourceClient,
  WORKSPACE_RESOURCES_CONTRACT,
} from "@yomni/plugin-sdk/workspace-resources";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { conversationOwner } from "./fixtures/conversation-owner";
import { uiFramesSource } from "../src/main/platform/ui-frames-source";

it("creates, switches and restores an ungrouped conversation workspace without Projects or Runs", async () => {
  let context!: PluginContext;
  let terminalSession: string | undefined;
  const consumer = {
    manifest: parsePluginManifest({
      id: "example.workspace-ui",
      name: "Workspace UI",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: [
        "yomni.app-workspaces.read",
        "yomni.app-workspaces.write",
        "yomni.workspace-resources.manage",
      ],
      declarations: {},
      consumes: {
        bindings: { ...WORKSPACE_BINDING_CONTRACT, autoBind: true },
        resources: { ...WORKSPACE_RESOURCES_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host: PluginContext) => {
        context = host;
      },
    }),
  };
  const owner = await conversationOwner({
    sources: [
      await localPluginSource(resolve("../../plugins/workspaces")),
      await localPluginSource(resolve("../../plugins/conversation-workspaces")),
      uiFramesSource({
        snapshot: async () => {
          throw new Error("No window is used");
        },
        action: async () => {
          throw new Error("No window is used");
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
      consumer,
    ],
  });
  const first = join(owner.root, "first"),
    second = join(owner.root, "second");
  await Promise.all([mkdir(first), mkdir(second)]);
  const resources = new WorkspaceResourceClient(context.services!.resources!);
  const a = await resources.register({ path: first }),
    b = await resources.register({ path: second });
  let workspaces = new ConversationWorkspaceClient(context.services!.bindings!);
  expect(await workspaces.context({})).toEqual({ source: "session" });
  const draft = await owner.domainClient.create(undefined);
  const previous = (await resources.list()).length;
  const [prepared, repeated] = await Promise.all([
    workspaces.ensure({ sessionId: draft.id }),
    workspaces.ensure({ sessionId: draft.id }),
  ]);
  expect(repeated).toEqual(prepared);
  expect((await resources.list()).length).toBe(previous + 1);
  expect((await owner.domainClient.get(draft.id))?.workspaceBinding).toEqual(
    prepared,
  );
  const { sessionId } = await workspaces.createConversation(undefined, {
    resourceId: a.id,
    path: first,
  });
  expect(await workspaces.context({ sessionId })).toEqual({
    source: "resource",
    sessionId,
    path: first,
  });
  expect(
    (await owner.domainClient.get(sessionId as never))?.projectId,
  ).toBeUndefined();
  terminalSession = sessionId;
  await expect(
    workspaces.bind(undefined, sessionId, { resourceId: b.id, path: second }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  terminalSession = undefined;
  await workspaces.bind(undefined, sessionId, {
    resourceId: b.id,
    path: second,
  });
  expect((await workspaces.context({ sessionId })).path).toBe(second);
  const enabled = new Set(owner.runtime.list().map((item) => item.manifest.id));
  enabled.delete("yomni.app-workspaces");
  await owner.runtime.reconcile(enabled);
  enabled.add("yomni.app-workspaces");
  await owner.runtime.reconcile(enabled);
  workspaces = new ConversationWorkspaceClient(context.services!.bindings!);
  expect(await workspaces.ensure({ sessionId: draft.id })).toEqual(prepared);
  expect((await workspaces.context({ sessionId })).path).toBe(second);
  expect(
    owner.runtime
      .list()
      .some(
        (item) =>
          item.manifest.id === "yomni.app-projects" ||
          item.manifest.id === "yomni.runs",
      ),
  ).toBe(false);
});
