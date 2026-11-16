import { expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginManifest } from "@yomni/plugin-host";
import { AGENT_SUPPORT_PROVIDER_CONTRACTS } from "@yomni/contracts/agent-support";
import { agentSupportContributions } from "../../../packages/plugin-sdk/src/agent-support-provider";
import { bindPluginModule } from "../../../packages/plugin-sdk/src/yomni-binding";
import { pluginPath } from "../tools/workspace-paths.mjs";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { conversationOwner } from "./fixtures/conversation-owner";

const directory = pluginPath;

it("replays durable deletion receipts without Runs, preserving disabled owners across Support restart", async () => {
  const delivered = vi.fn(
    async (
      _event: import("@yomni/contracts/agent-support").AgentSupportSessionDeleted,
    ) => {},
  );
  const support = await localPluginSource(directory("agent-support"));
  const source = {
    manifest: parsePluginManifest({
      id: "example.derived-data",
      name: "Derived data",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.agent-support.manage"],
      optionalPermissions: ["yomni.agent-support.manage"],
      provides: {
        "example.derived-data.agent-support.cleanups":
          AGENT_SUPPORT_PROVIDER_CONTRACTS.cleanups,
      },
      declarations: {},
    }),
    load: async () =>
      bindPluginModule({
        activate: async (host) =>
          agentSupportContributions(host, { sessionDeleted: delivered }),
      }),
  };
  let f = await conversationOwner({ sources: [support, source] });
  const owners = new Set(f.runtime.list().map((entry) => entry.manifest.id));
  expect(owners.has("yomni.runs")).toBe(false);
  const inactive = new Set(
    [...owners].filter(
      (owner) => owner !== source.manifest.id && owner !== support.manifest.id,
    ),
  );
  await f.runtime.reconcile(inactive);
  const conversation = await f.domainClient.create(undefined);
  await f.domainClient.delete(conversation.id, {
    owners: [],
    forgetDerivedData: true,
  });
  expect(await f.domainClient.get(conversation.id)).toBeNull();
  expect(await f.domainClient.pendingPluginCleanups()).toEqual([
    expect.objectContaining({
      sessionId: conversation.id,
      owners: [source.manifest.id],
    }),
  ]);
  expect(delivered).not.toHaveBeenCalled();

  await f.runtime.reconcile(new Set([...inactive, support.manifest.id]));
  await vi.waitFor(async () => {
    const pending = JSON.parse(
      await readFile(
        join(f.root, support.manifest.id, "pending-cleanups.json"),
        "utf8",
      ),
    );
    expect(pending["workflow-receipts"]).toEqual([source.manifest.id]);
  });
  expect(delivered).not.toHaveBeenCalled();

  // Receipts are owned by workflow storage, not the previously running Support instance.
  f = await f.reopen();
  await vi.waitFor(async () =>
    expect(await f.domainClient.pendingPluginCleanups()).toEqual([]),
  );
  expect(delivered).toHaveBeenCalledTimes(1);
  expect(delivered.mock.calls[0]![0]).toMatchObject({
    sessionId: conversation.id,
    forgetDerivedData: true,
  });
});
