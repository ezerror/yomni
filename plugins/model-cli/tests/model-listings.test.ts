import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

it.each([true, false])("keeps the saved menu off the live picker and recovers a repaired program (cached=%s)", async cached => {
  const { service, store, sync, list, row, ids } = fixture(cached);
  vi.mocked(service.findAgentExecutable).mockRestore();
  const file = join(root, "catalog.cjs");
  await writeFile(file, "");
  await sync(file);
  const active = await row();
  expect(await ids()).toEqual(["a", "b", "c"]);
  await rm(file);
  const missing = await service.discover({ adapterId: "test", executable: file, version: false });
  expect(missing[0]?.error).toMatch(/not found/i);
  expect(missing[0]?.error).not.toContain(root);
  expect(await service.syncLaunchModels(command(file), false)).toBe(true);
  const saved = await new ConnectionStore(root).get(active.id);
  expect(saved.inspection).toMatchObject({
    status: { state: "unavailable", windows: [] }, connected: false,
    models: menu("a", "b", "c"), account: { state: "connected" },
  });
  expect(await ids()).toEqual([]);
  expect(saved.availableModels).toEqual([]);
  expect(await sync(file)).toBe(false);
  expect(list).toHaveBeenCalledTimes(1);
  await writeFile(file, "updated");
  list.mockResolvedValue(menu("fixed"));
  expect(await service.syncLaunchModels(command(file), false)).toBe(true);
  expect(await ids()).toEqual(["fixed"]);
  expect((await row()).id).toBe(active.id);
  expect((await store.metadata(active.id))?.status).toBeUndefined();
  expect(list).toHaveBeenCalledTimes(2);
});

it.each([true, false])("publishes a restored managed menu after direct inspection without another discovery cycle (cached=%s)", async cached => {
  const { list, service, sync, row, ids } = fixture(cached);
  vi.mocked(service.findAgentExecutable).mockRestore();
  const executable = join(root, "inspect.cjs");
  await writeFile(executable, "");
  await sync(executable);
  const current = await row();
  await rm(executable);
  await sync(executable);
  expect(await ids()).toEqual([]);
  await writeFile(executable, "fixed");
  list.mockResolvedValue(menu("restored"));
  expect((await service.inspect(current.id)).models).toEqual(menu("restored"));
  expect(await ids()).toEqual(["restored"]);
  const saved = await new ConnectionStore(root).get(current.id);
  expect(saved.models).toEqual(["restored"]);
  expect(saved.availableModels).toEqual(["restored"]);
});

it("does not recover stale menus or entitlements from a copied inspection in another connection row", async () => {
  const { store, sync, row } = fixture();
  await sync();
  const managed = await row();
  await store.save({ name: "Other", adapterId: "test", executable: "other",
    authentication: "cli", enabled: true, models: ["other"] });
  const connections = JSON.parse(await readFile(join(root, "connections.json"), "utf8"));
  expect(connections.find((item: { id: string }) => item.id === managed.id)).not.toHaveProperty("inspection");
  await rm(join(root, "metadata", managed.id + ".json"));
  expect((await new ConnectionStore(root).get(managed.id)).inspection).toBeUndefined();
});

it("distinguishes an unsupported command from a missing file and a repaired launcher by folder", async () => {
  const { service } = fixture();
  const other = join(root, "other");
  await mkdir(other);
  const commandA = join(root, "test.cmd");
  const commandB = join(other, "test.cmd");
  const discover = async (executable: string) => (await service.discover({ adapterId: "test", executable, version: false }))[0]!;
  await writeFile(commandA, "@echo broken");
  await writeFile(commandB, '@"node" "%dp0%\\program.cjs" %*');
  await writeFile(join(other, "program.cjs"), "");
  expect((await discover(commandA)).error).toMatch(/not runnable/i);
  expect((await discover(commandA)).error).not.toContain(root);
  expect((await discover(commandB)).executable).toBe(join(other, "program.cjs"));
  await rm(commandA);
  const absent = await discover(commandA);
  expect(absent.error).toMatch(/not found/i);
  expect(absent.error).not.toMatch(/not runnable/i);
  await writeFile(commandA, '@"node" "%dp0%\\program.cjs" %*');
  await writeFile(join(root, "program.cjs"), "");
  expect(await discover(commandA)).toEqual({ adapterId: "test", executable: join(root, "program.cjs") });
});

it("does not publish a previous account after switching to an unavailable command", async () => {
  const { service, sync, row, ids, list } = fixture(false);
  await sync("one");
  vi.mocked(service.findAgentExecutable).mockReturnValue(undefined);
  expect(await sync("two")).toBe(true);
  expect((await row()).inspection).toBeUndefined();
  expect(await ids()).toEqual([]);
  expect(await sync("two")).toBe(false);
  vi.mocked(service.findAgentExecutable).mockReturnValue("two");
  list.mockResolvedValue(menu("other"));
  await service.syncLaunchModels(command("two"), false);
  expect(await ids()).toEqual(["other"]);
});

it("does not treat a failed probe as a logout or retain stale account entitlements", async () => {
  const { sync, ids, row, service, adapter } = fixture(false);
  const inspect = vi.spyOn(adapter, "inspect");
  inspect.mockResolvedValueOnce({
    connected: true, models: menu("one"),
    account: { state: "connected", managed: false, subscription: true, label: "Test" },
    status: { state: "ready", observedAt: 5, windows: [{ id: "day", remainingPercent: 8 }] },
  });
  await sync();
  inspect.mockRejectedValueOnce(new Error("simulated transient failure at private path"));
  await sync();
  const failed = (await row()).inspection!;
  expect(failed.connected).toBe(false);
  expect(failed.account).toEqual({ state: "connected", managed: false, label: "Test" });
  expect(failed.status).toMatchObject({ state: "unavailable", windows: [] });
  expect(JSON.stringify(failed)).not.toContain("private");
  expect(failed.models).toEqual(menu("one"));
  expect(await ids()).toEqual([]);
  inspect.mockResolvedValueOnce({
    connected: true, models: menu("signin"),
    account: { state: "sign-in-required", managed: false, label: "Test" },
  });
  await service.syncLaunchModels(command(), false);
  expect((await row()).inspection?.account.state).toBe("sign-in-required");
  expect(await ids()).toEqual([]);
  expect((await row()).inspection?.models).toEqual(menu("signin"));
});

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
