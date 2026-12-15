import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConnection } from "@yomni/contracts";
import { AcpAdapter } from "../src/adapters/acp-adapter";
import { ConnectionStore } from "../src/connection-store";
import { ConnectionService } from "../src/connection-service";

let root: string;
const input = {
  adapterId: "fixture",
  name: "Fixture",
  executable: "fixture",
  authentication: "cli",
  enabled: true,
  models: ["one"],
} as const;
const connection: AgentConnection = {
  ...input,
  models: ["one"],
  id: "fixture",
  updatedAt: "",
};
const models = [{ id: "one", name: "One", reasoningEfforts: [] }];
const definition = {
  id: "fixture",
  name: "Fixture",
  executable: "fixture",
  providerId: "fixture",
  args: [],
  inspectModels: async () => models,
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-list-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("refuses a restored isolated ACP account before resolving the ordinary launcher", async () => {
  const resolveLaunch = vi.fn(async () => undefined);
  const adapter = new AcpAdapter({ ...definition, resolveLaunch }, root);
  await expect(
    adapter.inspect({ ...connection, authentication: "isolated-cli" }),
  ).rejects.toThrow(/account/i);
  expect(resolveLaunch).not.toHaveBeenCalled();
});
it("allows best-effort preparation failures without exposing private file paths", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const prepare = vi.fn(async () => {
    throw new Error("private-folder");
  });
  const adapter = new AcpAdapter({ ...definition, account: { prepare } }, root);
  expect((await adapter.inspect(connection)).models).toEqual(models);
  expect(prepare).toHaveBeenCalledWith(
    {},
    "cli",
    expect.any(Function),
    "listing",
  );
  expect(warn).toHaveBeenCalledOnce();
  expect(String(warn.mock.calls)).not.toContain("private-folder");
});
it.each(["prepare", "resolve", "list"])(
  "discards a catalog if the native home changed during %s",
  async (phase) => {
    let home = root;
    const change = (at: string) => {
      if (phase === at) home = join(root, "other");
    };
    const inspectModels = vi.fn(async () => {
      change("list");
      return models;
    });
    const adapter = new AcpAdapter(
      {
        ...definition,
        extensions: { nativeRoot: () => home },
        account: { prepare: async () => change("prepare") },
        resolveLaunch: async () => {
          change("resolve");
          return undefined;
        },
        inspectModels,
      },
      root,
    );
    await expect(adapter.inspect(connection)).rejects.toThrow(/configuration/i);
    expect(inspectModels).toHaveBeenCalledTimes(phase === "list" ? 1 : 0);
  },
);
it.each(["edit", "remove"])(
  "cannot publish old inspection data after a connection %s",
  async (action) => {
    const store = new ConnectionStore(root);
    const saved = await store.save({ ...input, models: ["one"] });
    const adapter = new AcpAdapter(
      {
        ...definition,
        inspectModels: async () => {
          if (action === "edit")
            await store.save({ ...saved, executable: "other" });
          else await store.remove(saved.id);
          return models;
        },
      },
      root,
    );
    const service = new ConnectionService(store, async () => {}, [adapter]);
    await expect(service.inspect(saved.id)).rejects.toThrow(/connection/i);
    expect(await store.metadata(saved.id)).toBeUndefined();
  },
);
