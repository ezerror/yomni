import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentLaunchCatalog,
  ConnectionInspection,
  StartRunInput,
} from "@yomni/contracts";
import { AcpAdapter } from "../src/adapters/acp-adapter";
import { ConnectionStore } from "../src/connection-store";
import { ConnectionService } from "../src/connection-service";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "model-menu-"));
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 4 });
});
const menu = (...ids: string[]) =>
  ids.map((id) => ({ id, name: id, reasoningEfforts: [] }));
const command = (executable = "local") =>
  ({
    preferences: { overrides: {}, defaultAgentId: "test" },
    agents: [
      {
        id: "test",
        adapterId: "test",
        name: "Test",
        executable,
        enabled: true,
      },
    ],
  }) as unknown as AgentLaunchCatalog;
function fixture(enabled = true) {
  const store = new ConnectionStore(root);
  const list = vi
    .fn<() => Promise<ConnectionInspection["models"]>>()
    .mockResolvedValue(menu("a", "b", "c"));
  const adapter = new AcpAdapter(
    {
      id: "test",
      name: "Test",
      args: [],
      providerId: "test",
      executable: "local",
      keepRicherListings: enabled,
      inspectModels: list,
    },
    root,
  );
  const service = new ConnectionService(store, async () => {}, [adapter]);
  vi.spyOn(service, "findAgentExecutable").mockImplementation(
    (command) => command,
  );
  const sync = (exe = "local", manual = true) =>
    service.syncLaunchModels(command(exe), true, manual ? "test" : undefined);
  const row = async () => (await store.list())[0]!;
  const ids = async () => (await service.profiles())[0]?.models;
  return { service, adapter, store, list, sync, row, ids };
}

it("keeps a short menu usable in profiles and chat but only writes the actual probe to disk", async () => {
  const { service, list, sync, row, ids } = fixture();
  await sync();
  list.mockResolvedValue([{ ...menu("a")[0]!, name: "renamed" }, ...menu("d")]);
  await sync();
  expect(await ids()).toEqual(["a", "d", "b", "c"]);
  const item = await row();
  expect(item.inspection?.models[0]?.name).toBe("renamed");
  await expect(
    service.runtime(item.id, {
      projectId: "test",
      sessionId: "test" as StartRunInput["sessionId"],
      content: "example",
      selection: { model: "c", reasoningEffort: "none", profileId: item.id },
    }),
  ).resolves.toBeDefined();
  expect((await new ConnectionStore(root).get(item.id)).models).toEqual([
    "a",
    "d",
  ]);
  list.mockResolvedValue(menu("u", "v", "w", "x"));
  await sync();
  expect(await ids()).toEqual(["u", "v", "w", "x"]);
});
it("holds a temporary probe failure only for its own menu and honors forced refresh", async () => {
  const { sync, ids, list } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  await sync();
  vi.setSystemTime(Date.now() + 301000);
  list.mockRejectedValueOnce(new Error("offline"));
  await sync("local", false);
  expect(await ids()).toEqual(["a", "b", "c"]);
  await sync("local", false);
  expect(list).toHaveBeenCalledTimes(2);
  list.mockResolvedValue(menu("d", "e", "f"));
  await sync();
  expect(await ids()).toEqual(["d", "e", "f"]);
});
it.each(["fixed", "still refused", "account changed", "succeeded"])(
  "handles manual refresh during an in-flight model lookup (%s)", async outcome => {
    const { sync, list, service, row, ids, adapter } = fixture();
    await sync();
    const connection = await row();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    list.mockImplementationOnce(async () => {
      started.resolve();
      await finish.promise;
      if (outcome === "succeeded") return menu("s1", "s2", "s3");
      throw new Error("command refused");
    });
    const lookup = adapter.inspect(connection).catch(() => undefined);
    await started.promise;
    if (outcome === "still refused") list.mockRejectedValueOnce(new Error("still refused"));
    else list.mockResolvedValue(menu("d", "e", "f"));
    const next = vi.spyOn(adapter.listings!, "request");
    const refreshes = [sync(), sync()];
    try {
      await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(2));
      if (outcome === "account changed") await service.invalidateAccount(connection.id);
    } finally {
      finish.resolve();
      await Promise.all([lookup, ...refreshes]);
    }
    expect(list).toHaveBeenCalledTimes(["fixed", "still refused"].includes(outcome) ? 3 : 2);
    if (outcome === "account changed") expect(adapter.listings!.models(connection)).toBeUndefined();
    else if (outcome === "succeeded") expect(adapter.listings!.models(connection)?.[0]?.id).toBe("s1");
    else {
      await sync("local", false);
      expect(list).toHaveBeenCalledTimes(3);
      expect(await ids()).toEqual(outcome === "fixed" ? ["d", "e", "f"] : ["a", "b", "c"]);
    }
  },
);

it.each(["now available", "upgraded", "replaced after failure"])(
  "invalidates the ACP probe cache for an unchanged path that is %s", async mode => {
    const { adapter, sync, ids, list, row } = fixture();
    const file = join(root, "目录", "tool.cjs");
    await mkdir(join(root, "目录"));
    if (mode !== "now available") await writeFile(file, "v1");
    await sync(file);
    const item = await row();
    expect(adapter.listings!.due(item)).toBe(false);
    if (mode === "replaced after failure") {
      list.mockRejectedValueOnce(new Error("unavailable"));
      await sync(file);
      expect(adapter.listings!.due(item)).toBe(false);
    }
    await writeFile(file, "v2-updated");
    expect(adapter.listings!.due(item)).toBe(true);
    list.mockResolvedValue(menu("brand-new"));
    await sync(file, false);
    expect(await ids()).toEqual(["brand-new"]);
  },
);

it("ignores an older ACP listing and live update delivered after replacing its executable", async () => {
  const { adapter, sync, list, row, ids } = fixture();
  const file = join(root, "entry.cjs");
  await writeFile(file, "v1");
  await sync(file);
  const item = await row();
  const observe = adapter.listings!.observe(item);
  const held = Promise.withResolvers<ConnectionInspection["models"]>();
  list.mockReturnValueOnce(held.promise);
  const request = sync(file);
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  try {
    await writeFile(file, "v2-renamed");
    observe(menu("obsolete-live"));
    expect(adapter.listings!.models(item)).toBeUndefined();
  } finally {
    held.resolve(menu("obsolete-list"));
    await request;
  }
  expect(await ids()).toEqual(["a", "b", "c"]);
  list.mockResolvedValue(menu("new"));
  await sync(file, false);
  expect(await ids()).toEqual(["new"]);
});

it("does not merge between launch commands or after an account invalidation", async () => {
  const { service, sync, ids, list, row } = fixture();
  await sync();
  list.mockResolvedValue(menu("d", "e"));
  await sync("other");
  expect(await ids()).toEqual(["d", "e"]);
  await service.invalidateAccount((await row()).id);
  list.mockResolvedValue(menu("f"));
  await sync("other");
  expect(await ids()).toEqual(["f"]);
});
it("rejects a result returned after invalidating its account while the first inspection runs", async () => {
  const { service, store, list } = fixture();
  const item = await service.save({
    name: "Test",
    adapterId: "test",
    executable: "local",
    authentication: "cli",
    enabled: true,
    models: ["a"],
  });
  list.mockImplementationOnce(async () => {
    await service.invalidateAccount(item.id);
    return menu("old");
  });
  await expect(service.inspect(item.id)).rejects.toThrow(/changed/i);
  expect(await store.metadata(item.id)).toBeUndefined();
});
it("keeps the enabled selection manual even when inspection returns a richer menu", async () => {
  const { service, list, ids } = fixture();
  const item = await service.save({
    name: "Test",
    adapterId: "test",
    executable: "local",
    authentication: "cli",
    enabled: true,
    models: ["a"],
  });
  await service.inspect(item.id);
  list.mockResolvedValue(menu("d"));
  expect((await service.inspect(item.id)).models.map((m) => m.id)).toEqual([
    "d",
    "a",
    "b",
    "c",
  ]);
  expect(await ids()).toEqual(["a"]);
});
it("replaces an ordinary provider's menu when it shrinks", async () => {
  const { sync, list, ids } = fixture(false);
  await sync();
  list.mockResolvedValue(menu("d"));
  await sync();
  expect(await ids()).toEqual(["d"]);
});
it("does not suppress the scheduled recheck of a short menu even if another CLI changes mid-interval", async () => {
  const { sync, service, list, ids } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  await sync();
  list.mockResolvedValue(menu("x"));
  await sync();
  list.mockResolvedValue(menu("u", "v", "w", "z"));
  vi.setSystemTime(Date.now() + 299999);
  await service.syncLaunchModels(command(), false);
  expect(list).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 1);
  await service.syncLaunchModels(command(), false);
  expect(await ids()).toEqual(["u", "v", "w", "z"]);
});
it("retries a failed discovery at 30 seconds without clearing the usable menu", async () => {
  const { sync, service, list, ids } = fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  await sync();
  list.mockRejectedValueOnce(new Error("temporary"));
  await sync();
  vi.setSystemTime(Date.now() + 29999);
  await service.syncLaunchModels(command(), false);
  expect(list).toHaveBeenCalledTimes(2);
  expect(await ids()).toEqual(["a", "b", "c"]);
  vi.setSystemTime(Date.now() + 1);
  await service.syncLaunchModels(command(), false);
  expect(list).toHaveBeenCalledTimes(3);
});
it("drops an invalidated background lookup without clearing the connected account", async () => {
  const { sync, service, row, list, ids } = fixture();
  await sync();
  const id = (await row()).id;
  list.mockImplementationOnce(async () => {
    await service.invalidateAccount(id);
    return menu("old");
  });
  await sync();
  expect(await ids()).toEqual(["a", "b", "c"]);
});
