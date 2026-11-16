import type { SessionId } from "@yomni/contracts";
import { expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parsePluginManifest } from "@yomni/plugin-host";
import {
  AGENT_SUPPORT_PROVIDER_CONTRACTS,
  type AgentSupportSessionDeleted,
} from "@yomni/contracts/agent-support";
import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { conversationOwner } from "./fixtures/conversation-owner";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import type { ConversationOwnerOptions } from "./fixtures/conversation-runtime";

async function fixture(
  deliver: (event: AgentSupportSessionDeleted) => Promise<void>,
  faults?: ConversationOwnerOptions["faults"],
) {
  const source = {
    manifest: parsePluginManifest({
      id: "example.cleanup",
      name: "Cleanup",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.agent-support.manage"],
      optionalPermissions: ["yomni.agent-support.manage"],
      declarations: {},
      provides: {
        "example.cleanup.agent-support.cleanups":
          AGENT_SUPPORT_PROVIDER_CONTRACTS.cleanups,
      },
    }),
    load: async () => ({
      activate: async (host: import("@yomni/contracts").PluginContext) =>
        agentSupportContributions(host, { sessionDeleted: deliver }),
    }),
  };
  return conversationOwner({
    ...(faults ? { faults } : {}),
    sources: [await builtSource("agent-support"), source],
  });
}

it("drains a second deletion arriving during a cleanup pass without depending on a Run owner", async () => {
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let first = "";
  const deliver = vi.fn(async (event: AgentSupportSessionDeleted) => {
    if (event.sessionId === first) {
      entered();
      await gate;
    }
  });
  const f = await fixture(deliver);
  const a = await f.records.create({ title: "First" }),
    b = await f.records.create({ title: "Second" });
  first = a.id;
  await f.domainClient.delete(a.id as SessionId);
  await started;
  await f.domainClient.delete(b.id as SessionId);
  release();
  await vi.waitFor(async () =>
    expect(await f.domainClient.pendingPluginCleanups()).toEqual([]),
  );
  expect(deliver.mock.calls.map(([event]) => event.sessionId)).toEqual([
    a.id,
    b.id,
  ]);
  expect(
    f.runtime.list().some((entry) => entry.manifest.id === "yomni.runs"),
  ).toBe(false);
});

it.each([false, true])(
  "preserves deletion truth and cleanup receipts when a remove acknowledgement fails (committed=%s)",
  async (committed) => {
    const delivered = vi.fn(async (_event: AgentSupportSessionDeleted) => {
      throw new Error("Provider storage is temporarily unavailable");
    });
    const f = await fixture(delivered, {
      recordRemove: async (_input, perform) => {
        if (committed) await perform();
        throw new Error("file locked");
      },
    });
    const record = await f.records.create({ title: "Source", projectId: "p" });
    await expect(
      f.domainClient.delete(record.id as SessionId, {
        owners: [],
        forgetDerivedData: true,
      }),
    ).rejects.toThrow("file locked");
    const stored = await f.records.get({ id: record.id, includeDeleted: true });
    if (committed) {
      expect(stored?.deletedAt).toBeDefined();
      expect(await f.domainClient.pendingPluginCleanups()).toEqual([
        expect.objectContaining({
          sessionId: record.id,
          owners: ["example.cleanup"],
          forgetDerivedData: true,
        }),
      ]);
    } else {
      expect(stored?.deletedAt).toBeUndefined();
      expect(await f.domainClient.pendingPluginCleanups()).toEqual([]);
      expect(delivered).not.toHaveBeenCalled();
    }
  },
);

it("retries cleanup after provider recovery independently of a corrupt Run observation queue", async () => {
  let available = false;
  const deliver = vi.fn(async (_event: AgentSupportSessionDeleted) => {
    if (!available)
      throw new Error("Provider storage is temporarily unavailable");
  });
  const f = await fixture(deliver);
  await mkdir(join(f.root, "yomni.runs"), { recursive: true });
  await writeFile(
    join(f.root, "yomni.runs", "observations.json"),
    "not valid JSON",
  );
  const record = await f.records.create({ title: "Delete" });
  await f.domainClient.delete(record.id as SessionId, {
    owners: [],
    forgetDerivedData: true,
  });
  await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce());
  expect(await f.domainClient.pendingPluginCleanups()).toHaveLength(1);
  const selected = new Set(f.runtime.list().map((entry) => entry.manifest.id));
  selected.delete("example.cleanup");
  await f.runtime.reconcile(selected);
  available = true;
  selected.add("example.cleanup");
  await f.runtime.reconcile(selected);
  await vi.waitFor(async () =>
    expect(await f.domainClient.pendingPluginCleanups()).toEqual([]),
  );
  expect(deliver).toHaveBeenCalledTimes(2);
  await f.runtime.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(deliver).toHaveBeenCalledTimes(2);
});
