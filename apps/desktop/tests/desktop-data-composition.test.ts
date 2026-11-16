import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Attachment } from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import { ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import { builtPlugin } from "./built-plugin";
import {
  desktopDataSources,
  DESKTOP_DATA_OWNER,
  DESKTOP_WORKSPACE_OWNER,
  DESKTOP_CONTENT_OWNER,
} from "../src/main/plugins/embedded/desktop-data";

it("keeps native conversation and workspace clients available while Content stops and restores attachments when it returns", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-desktop-data-"));
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async (id) => join(root, id),
  );
  try {
    const owners = [
      "yomni.workspace-resources",
      "yomni.app-workspaces",
      "yomni.conversations",
      "yomni.run-state",
      "yomni.conversation-workflow",
      "yomni.content",
      "yomni.history-search",
    ];
    for (const id of owners) runtime.add((await builtPlugin(id)).source);
    for (const source of desktopDataSources) runtime.add(source);
    const selected = new Set([
      ...owners,
      ...desktopDataSources.map((source) => source.manifest.id),
    ]);
    await runtime.reconcile(selected);
    expect(
      runtime
        .list()
        .filter((entry) => entry.error)
        .map(({ manifest, error }) => ({ id: manifest.id, error })),
    ).toEqual([]);
    const workspaceSignal = runtime.lifetime(DESKTOP_WORKSPACE_OWNER).signal;
    const conversationSignal = runtime.lifetime(DESKTOP_DATA_OWNER).signal;
    const created = (await runtime
      .serviceHandle(DESKTOP_DATA_OWNER, "workflowWrite")
      .call("create", { args: [undefined] })) as ConversationWorkflowSnapshot;
    const scope = { sessionId: created.id };
    const workspace = () =>
      runtime
        .serviceHandle(DESKTOP_WORKSPACE_OWNER, "workspaceBindings")
        .call("context", scope);
    expect(await workspace()).toMatchObject(scope);
    const attachment = (await runtime
      .serviceHandle(DESKTOP_CONTENT_OWNER, "attachmentUploads")
      .call("upload", {
        name: "native-content.txt",
        bytes: new TextEncoder().encode("retained content"),
      })) as Attachment;
    const oldAttachments = runtime.serviceHandle(
      DESKTOP_CONTENT_OWNER,
      "attachmentCatalog",
    );
    selected.delete("yomni.content");
    await runtime.reconcile(selected);
    expect(runtime.available(DESKTOP_CONTENT_OWNER)).toBe(false);
    expect(runtime.available(DESKTOP_WORKSPACE_OWNER)).toBe(true);
    expect(runtime.available(DESKTOP_DATA_OWNER)).toBe(true);
    expect(workspaceSignal.aborted).toBe(false);
    expect(conversationSignal.aborted).toBe(false);
    expect(await workspace()).toMatchObject(scope);
    expect(
      await runtime
        .serviceHandle(DESKTOP_DATA_OWNER, "workflowQuery")
        .call("get", { args: [created.id] }),
    ).toMatchObject({ id: created.id });
    await expect(
      oldAttachments.call("get", { id: attachment.id }),
    ).rejects.toThrow();
    selected.add("yomni.content");
    await runtime.reconcile(selected);
    expect(
      await runtime
        .serviceHandle(DESKTOP_CONTENT_OWNER, "attachmentCatalog")
        .call("get", { id: attachment.id }),
    ).toMatchObject({ id: attachment.id, name: "native-content.txt" });
    expect(await workspace()).toMatchObject(scope);
    expect(workspaceSignal.aborted).toBe(false);
    expect(conversationSignal.aborted).toBe(false);
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});
