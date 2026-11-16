import { expect, it } from "vitest";
import { resolve } from "node:path";
import type { PluginContext, SessionId } from "@yomni/contracts";
import { parsePluginManifest } from "@yomni/plugin-host";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";

it("opens, edits and deletes a projectless conversation through the actual conversation views package", async () => {
  let context!: PluginContext;
  const owner = await conversationOwner({
    sources: [
      await localPluginSource(resolve("../../plugins/workspaces")),
      await localPluginSource(resolve("../../plugins/conversation-workspaces")),
      await localPluginSource(resolve("../../plugins/history-search")),
      await localPluginSource(resolve("../../plugins/conversation-views")),
      {
        manifest: parsePluginManifest({
          apiVersion: 1,
          id: "example.conversation-reader",
          name: "Conversation reader",
          version: "1.0.0",
          main: "embedded",
          permissions: [
            "yomni.app-conversations.read",
            "yomni.app-conversations.write",
            "yomni.history.read",
          ],
          declarations: {},
          consumes: {
            query: {
              contract: "yomni.conversations.catalog",
              apiVersion: 1,
              autoBind: true,
            },
            edit: {
              contract: "yomni.conversations.operations",
              apiVersion: 1,
              autoBind: true,
            },
            history: {
              contract: "yomni.conversations.history",
              apiVersion: 1,
              autoBind: true,
            },
          },
        }),
        load: async () => ({
          activate: async (host) => {
            context = host;
          },
        }),
      },
    ],
  });
  const { query, edit, history } = context.services!;
  const created = (await edit!.call("create", {})) as {
    id: SessionId;
    projectId?: string;
  };
  expect(created.projectId).toBeUndefined();
  const workspace = (await query!.call("workspace", {
    sessionId: created.id,
  })) as { source: string; path: string; projectId?: string };
  expect(workspace).toMatchObject({ source: "resource" });
  expect(workspace.path).toBeTruthy();
  expect(workspace.projectId).toBeUndefined();
  const changes = query!.subscribe("changed", { sessionId: created.id });
  await edit!.call("update", {
    id: created.id,
    patch: { title: "Projectless API" },
  });
  expect((await changes.next()).value).toMatchObject({ sessionId: created.id });
  expect(await query!.call("get", { id: created.id })).toMatchObject({
    title: "Projectless API",
  });
  expect(await query!.call("list", {})).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: created.id })]),
  );
  expect(
    await history!.call("snapshot", { sessionId: created.id }),
  ).toMatchObject({ sessionId: created.id, title: "Projectless API" });
  expect(
    await query!.call("search", {
      projectIds: [undefined],
      query: "Projectless",
    }),
  ).toEqual([expect.objectContaining({ id: created.id })]);
  await edit!.call("remove", { id: created.id });
  expect(await query!.call("get", { id: created.id })).toBeNull();
  expect(
    owner.runtime
      .list()
      .some(
        (entry) =>
          entry.manifest.id === "yomni.app-projects" ||
          entry.manifest.id === "yomni.runs",
      ),
  ).toBe(false);
  await changes.return?.();
});
