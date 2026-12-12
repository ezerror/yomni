import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PluginManifest, ServiceHandle } from "@yomni/contracts";
import {
  parsePluginPackage,
  PluginRuntime,
  ResourceLifetime,
} from "@yomni/plugin-host";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";
import { activate } from "../src/index";
import { WorkspaceResources } from "../src/resources";
import { WorkspaceStore } from "../src/store";
import type {
  WorkspaceLease,
  WorkspaceResource,
} from "@yomni/contracts/workspace-resources";
import { ConversationFoldersClient, WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";

const owner = parsePluginPackage(pkg, declaration).manifest;
const consumerIds = ["example.worker-a", "example.worker-b"];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-workspace-resources-"));
  const storage = join(root, "resource-owner");
  const runtime = new PluginRuntime(
    [],
    () => true,
    async () => storage,
  );
  cleanups.push(async () => {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  });
  runtime.add({ manifest: owner, load: async () => ({ activate }) });
  const services = new Map<string, Readonly<Record<string, ServiceHandle>>>();
  for (const id of consumerIds) {
    const manifest: PluginManifest = {
      id,
      name: id,
      apiVersion: 1,
      version: "1.0.0",
      main: "consumer.js",
      declarations: {},
      permissions: [
        "yomni.workspace-resources.manage",
        "yomni.workspace-resources.use",
        "yomni.workspace-resources.read-folders",
        ...(id===consumerIds[0] ? ["yomni.workspace-resources.manage-folders"] : []),
      ],
      consumes: {
        conversationFolders: {contract:"yomni.workspaces.conversation-folders",apiVersion:1,autoBind:true,optional:true},
        resources: {
          contract: "yomni.workspaces.resources",
          apiVersion: 1,
          autoBind: true,
        },
        leases: {
          contract: "yomni.workspaces.leases",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
        removals: {
          contract: "yomni.workspaces.removals",
          apiVersion: 1,
          transport: "reference",
          autoBind: true,
        },
      },
    };
    runtime.add({
      manifest,
      load: async () => ({
        activate: async (context) => {
          services.set(id, context.services!);
        },
      }),
    });
  }
  const wanted = new Set([owner.id, ...consumerIds]);
  await runtime.reconcile(wanted);
  expect(
    runtime.list().every((plugin) => plugin.state === "active"),
    JSON.stringify(runtime.list()),
  ).toBe(true);
  const handles = (id = consumerIds[0]!) => services.get(id)!;
  const allocate = async () =>
    handles().resources!.call("allocate", {
      label: "Workspace",
    }) as Promise<WorkspaceResource>;
  return { root, storage, runtime, wanted, handles, allocate };
}

describe("independent workspace resources", () => {
  it("persists session-local links, honors the read/manage split and preserves detached files",async()=>{
    const host=await fixture();
    const manage=new ConversationFoldersClient(host.handles().conversationFolders!);
    const reader=new ConversationFoldersClient(host.handles(consumerIds[1]).conversationFolders!);
    const scope={projectId:"p",sessionId:"s"};
    const resource=await host.allocate();
    await writeFile(join(resource.path,"note"),"ordinary directory");
    await Promise.all([manage.add(resource.id,scope,"Notes"),manage.add(resource.id,scope)]);
    expect(await reader.list(scope)).toEqual([{resourceId:resource.id,path:resource.path,name:"Notes"}]);
    expect(await reader.list({...scope,sessionId:"other"})).toEqual([]);
    expect(await reader.list({...scope,projectId:"other"})).toEqual([]);
    await expect(reader.remove(resource.id,scope)).rejects.toThrow();
    await host.runtime.reconcile(new Set());
    await host.runtime.reconcile(host.wanted);
    const restarted=new ConversationFoldersClient(host.handles().conversationFolders!);
    expect(await restarted.list(scope)).toHaveLength(1);
    await restarted.remove(resource.id,scope);
    expect(await restarted.list(scope)).toEqual([]);
    expect(await readFile(join(resource.path,"note"),"utf8")).toBe("ordinary directory");
  });
  it("admits management-only removal handles without granting directory use", async () => {
    const host = await fixture();
    let handles: Readonly<Record<string, ServiceHandle>> = {};
    const id = "example.directory-owner";
    host.runtime.add({
      manifest: {
        id,
        name: "Directory owner",
        version: "1.0.0",
        apiVersion: 1,
        main: "owner.js",
        declarations: {},
        permissions: ["yomni.workspace-resources.manage"],
        consumes: {
          resources: {
            contract: "yomni.workspaces.resources",
            apiVersion: 1,
            autoBind: true,
          },
          removals: {
            contract: "yomni.workspaces.removals",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
          },
          leases: {
            contract: "yomni.workspaces.leases",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
            optional: true,
          },
        },
      },
      load: async () => ({
        activate: async (context) => {
          handles = context.services!;
        },
      }),
    });
    await host.runtime.reconcile(new Set([...host.wanted, id]));
    expect(host.runtime.available(id)).toBe(true);
    expect(handles.leases).toBeUndefined();
    const api = new WorkspaceResourceClient(
      handles.resources!,
      undefined,
      handles.removals!,
    );
    const resource = await api.allocate();
    const reservation = await api.reserveRemoval(resource.id);
    reservation.cancel();
    await expect(api.acquire(resource.id)).rejects.toThrow(
      "lease service is unavailable",
    );
    expect(await api.resolve(resource.id)).toEqual(resource);
  });

  it("fences new leases during removal, cancels without changing identity and unregisters only on finish", async () => {
    const host = await fixture();
    const api = new WorkspaceResourceClient(
      host.handles().resources!,
      host.handles().leases!,
      host.handles().removals!,
    );
    const resource = await api.allocate();
    const active = await api.acquire(resource.id);
    await expect(api.reserveRemoval(resource.id)).rejects.toMatchObject({
      code: "BUSY",
    });
    active.release();
    const reservation = await api.reserveRemoval(resource.id);
    expect(reservation.generation).toEqual(expect.any(Symbol));
    expect(await api.busy(resource.id)).toEqual({ busy: true, leases: 0 });
    await expect(api.acquire(resource.id)).rejects.toMatchObject({
      code: "BUSY",
    });
    await expect(api.reserveRemoval(resource.id)).rejects.toMatchObject({
      code: "BUSY",
    });
    await expect(api.remove(resource.id)).rejects.toMatchObject({
      code: "BUSY",
    });
    reservation.cancel();
    reservation.cancel();
    expect(reservation.signal.aborted).toBe(true);
    await expect(reservation.finish()).rejects.toThrow();
    expect(await api.resolve(resource.id)).toEqual(resource);
    const next = await api.reserveRemoval(resource.id);
    await next.finish();
    expect(next.signal.aborted).toBe(true);
    await expect(api.resolve(resource.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // A reservation only unregisters; physical operations belong to the directory owner.
    expect(await readdir(resource.path)).toEqual([]);
  });

  it("automatically cancels a quiescing caller's reservation and never revives its old token", async () => {
    const host = await fixture();
    const first = new WorkspaceResourceClient(
      host.handles().resources!,
      host.handles().leases!,
      host.handles().removals!,
    );
    const second = new WorkspaceResourceClient(
      host.handles(consumerIds[1]!).resources!,
      host.handles(consumerIds[1]!).leases!,
      host.handles(consumerIds[1]!).removals!,
    );
    const resource = await first.allocate();
    const old = await first.reserveRemoval(resource.id);
    await host.runtime.reconcile(new Set([owner.id, consumerIds[1]!]));
    expect(old.signal.aborted).toBe(true);
    await expect(old.finish()).rejects.toThrow();
    const lease = await second.acquire(resource.id);
    lease.release();
    await host.runtime.reconcile(host.wanted);
    const fresh = new WorkspaceResourceClient(
      host.handles().resources!,
      host.handles().leases!,
      host.handles().removals!,
    );
    const reservation = await fresh.reserveRemoval(resource.id);
    old.cancel();
    expect(reservation.signal.aborted).toBe(false);
    await expect(second.acquire(resource.id)).rejects.toMatchObject({
      code: "BUSY",
    });
    reservation.cancel();
    expect((await second.acquire(resource.id)).signal.aborted).toBe(false);
  });

  it("supports the neutral SDK client without transforming native lease capabilities", async () => {
    const host = await fixture();
    const api = new WorkspaceResourceClient(
      host.handles().resources!,
      host.handles().leases!,
    );
    const resource = await api.allocate({ label: "Neutral resource" });
    const lease = await api.acquire(resource.id);
    expect(lease.path).toBe(resource.path);
    expect(lease.signal.aborted).toBe(false);
    expect(await api.busy(resource.id)).toEqual({ busy: true, leases: 1 });
    const controller = new AbortController();
    const events = api.subscribe({ signal: controller.signal });
    const released = events.next();
    lease.release();
    expect((await released).value?.resources[0]?.leases).toBe(0);
    controller.abort();
    await events.return?.();
    await api.remove(resource.id);
    await expect(api.resolve(resource.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const managementOnly = new WorkspaceResourceClient(
      host.handles().resources!,
    );
    await expect(managementOnly.acquire(resource.id)).rejects.toThrow(
      "lease service is unavailable",
    );
  });
  it("creates a caller-selected directory exclusively without reusing or deleting an existing target", async () => {
    const host = await fixture();
    const parent = join(host.root, "parent");
    await mkdir(parent);
    const created = (await host.handles().resources!.call("create", {
      parent,
      name: "child",
      label: "Child",
    })) as WorkspaceResource;
    expect(created.path).toBe(join(parent, "child"));
    await writeFile(join(created.path, "existing.txt"), "existing");
    await expect(
      host.handles().resources!.call("create", { parent, name: "child" }),
    ).rejects.toThrow();
    expect(await readFile(join(created.path, "existing.txt"), "utf8")).toBe(
      "existing",
    );
    await expect(
      host.handles().resources!.call("create", { parent, name: "../escape" }),
    ).rejects.toThrow("valid directory name");
    expect(await readdir(parent)).toEqual(["child"]);
    expect(
      await host.handles().resources!.call("resolve", { resource: created.id }),
    ).toEqual(created);
  });
  it("rolls back a failed allocation without deleting an existing registered directory", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "yomni-workspace-store-failure-"),
    );
    const lifetime = new ResourceLifetime();
    const store = new WorkspaceStore(join(root, "resources.json"));
    const resources = new WorkspaceResources(
      store,
      join(root, "allocated"),
      lifetime,
    );
    cleanups.push(async () => {
      await resources.close();
      await lifetime.dispose();
      await rm(root, { recursive: true, force: true });
    });
    await resources.initialize();
    vi.spyOn(store, "save").mockRejectedValue(new Error("storage unavailable"));
    await expect(resources.allocate()).rejects.toThrow("storage unavailable");
    expect(await readdir(join(root, "allocated"))).toEqual([]);
    const existing = join(root, "existing");
    await mkdir(existing);
    await writeFile(join(existing, "user.txt"), "user data");
    await expect(resources.register(existing)).rejects.toThrow(
      "storage unavailable",
    );
    expect(await readFile(join(existing, "user.txt"), "utf8")).toBe(
      "user data",
    );
    expect(resources.list()).toEqual([]);
  });
  it("holds independent leases beyond the acquiring RPC and refuses removal while any lease is live", async () => {
    const host = await fixture();
    const resource = await host.allocate();
    const first = (await host
      .handles()
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    const second = (await host
      .handles()
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    const other = (await host
      .handles(consumerIds[1])
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    expect(first.owner).toBe(consumerIds[0]);
    expect(typeof first.generation).toBe("symbol");
    expect(first.signal.aborted).toBe(false);
    expect(first.path).toBe(resource.path);
    await expect(
      host.handles().resources!.call("remove", { resource: resource.id }),
    ).rejects.toMatchObject({ code: "BUSY" });
    first.release();
    first.release();
    expect(first.signal.aborted).toBe(true);
    expect(() => first.assertActive()).toThrow();
    expect(second.signal.aborted).toBe(false);
    expect(other.signal.aborted).toBe(false);
    expect(
      await host.handles().resources!.call("busy", { resource: resource.id }),
    ).toEqual({ busy: true, leases: 2 });
    second.release();
    other.release();
    await host.handles().resources!.call("remove", { resource: resource.id });
    expect(await host.handles().resources!.call("list", {})).toEqual([]);
    await writeFile(join(resource.path, "retained.txt"), "retained");
    expect(await readFile(join(resource.path, "retained.txt"), "utf8")).toBe(
      "retained",
    );
  });

  it("revokes only the stopped caller's leases and never revives its old generation", async () => {
    const host = await fixture();
    const resource = await host.allocate();
    const oldHandle = host.handles().leases!;
    const old = (await oldHandle.call("acquire", {
      resource: resource.id,
    })) as WorkspaceLease;
    const other = (await host
      .handles(consumerIds[1])
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    await host.runtime.reconcile(new Set([owner.id, consumerIds[1]!]));
    expect(old.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    expect(
      await host
        .handles(consumerIds[1])
        .resources!.call("busy", { resource: resource.id }),
    ).toEqual({ busy: true, leases: 1 });
    await host.runtime.reconcile(host.wanted);
    await expect(
      oldHandle.call("acquire", { resource: resource.id }),
    ).rejects.toThrow();
    const replacement = (await host
      .handles()
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    old.release();
    expect(replacement.signal.aborted).toBe(false);
    expect(old.signal.aborted).toBe(true);
    replacement.release();
    other.release();
  });

  it("persists resources without persisting leases and invalidates provider-generation handles on restart", async () => {
    const host = await fixture();
    const resource = await host.allocate();
    const old = (await host
      .handles()
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    await host.runtime.reconcile(new Set());
    expect(old.signal.aborted).toBe(true);
    expect(() => old.path).toThrow();
    const saved = JSON.parse(
      await readFile(join(host.storage, "resources.json"), "utf8"),
    );
    expect(saved.resources).toHaveLength(1);
    expect(JSON.stringify(saved)).not.toContain("leases");
    await host.runtime.reconcile(host.wanted);
    expect(
      await host
        .handles()
        .resources!.call("resolve", { resource: resource.id }),
    ).toEqual(resource);
    expect(
      await host.handles().resources!.call("busy", { resource: resource.id }),
    ).toEqual({ busy: false, leases: 0 });
    const next = (await host
      .handles()
      .leases!.call("acquire", { resource: resource.id })) as WorkspaceLease;
    expect(next.generation).not.toBe(old.generation);
    old.release();
    expect(next.signal.aborted).toBe(false);
    next.release();
  });

  it("deduplicates directory registrations and serializes acquire against remove", async () => {
    const host = await fixture();
    const path = join(host.root, "external");
    await mkdir(path);
    const record = (await host
      .handles()
      .resources!.call("register", { path })) as WorkspaceResource;
    expect(await host.handles().resources!.call("register", { path })).toEqual(
      record,
    );
    const acquiring = host.handles().leases!.call("acquire", {
      resource: record.id,
    }) as Promise<WorkspaceLease>;
    const removing = host
      .handles()
      .resources!.call("remove", { resource: record.id });
    const blocked = expect(removing).rejects.toMatchObject({ code: "BUSY" });
    const lease = await acquiring;
    await blocked;
    lease.release();
    await host.handles().resources!.call("remove", { resource: record.id });
    const replacement = (await host
      .handles()
      .resources!.call("register", { path })) as WorkspaceResource;
    expect(replacement.id).not.toBe(record.id);
  });

  it("rejects a lease acquisition without a real calling activation", async () => {
    const host = await fixture();
    const resource = await host.allocate();
    const handle = host.runtime.services.hostHandle(
      { provider: owner.id, service: `${owner.id}.leases` },
      {
        contract: "yomni.workspaces.leases",
        apiVersion: 1,
        transport: "reference",
      },
    );
    await expect(
      handle.call("acquire", { resource: resource.id }),
    ).rejects.toThrow("activation-owned caller signal");
    expect(
      await host.handles().resources!.call("busy", { resource: resource.id }),
    ).toEqual({ busy: false, leases: 0 });
  });

  it("allows a consumer finalizer to release a lease before the provider is disposed", async () => {
    const host = await fixture();
    const resource = await host.allocate();
    let lease: WorkspaceLease | undefined;
    host.runtime.add({
      manifest: {
        id: "example.finalizer",
        name: "Finalizer",
        apiVersion: 1,
        version: "1.0.0",
        main: "fixture.js",
        declarations: {},
        permissions: ["yomni.workspace-resources.use"],
        consumes: {
          leases: {
            contract: "yomni.workspaces.leases",
            apiVersion: 1,
            transport: "reference",
            autoBind: true,
          },
        },
      },
      load: async () => ({
        activate: async (context) => {
          lease = (await context.services!.leases!.call("acquire", {
            resource: resource.id,
          })) as WorkspaceLease;
          context.lifetime.finalize(() => {
            expect(lease!.signal.aborted).toBe(false);
            lease!.release();
          });
        },
      }),
    });
    await host.runtime.reconcile(
      new Set([...host.wanted, "example.finalizer"]),
    );
    await host.runtime.close();
    expect(
      host.runtime
        .list()
        .find((plugin) => plugin.manifest.id === "example.finalizer")?.error,
    ).toBeUndefined();
    expect(lease?.signal.aborted).toBe(true);
  });
});

it("changes only future allocations when the default directory changes and preserves the old location if persistence fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-workspace-default-"));
  const lifetime = new ResourceLifetime();
  const resources = new WorkspaceResources(
    new WorkspaceStore(join(root, "resources.json")),
    join(root, "before"),
    lifetime,
  );
  try {
    await resources.initialize();
    const before = await resources.allocate();
    const signal = new AbortController().signal;
    await expect(
      resources.setDefaultDirectory(
        join(root, "failed"),
        async () => {
          throw new Error("disk full");
        },
        signal,
      ),
    ).rejects.toThrow("disk full");
    expect(resources.defaultDirectory()).toContain("before");
    let saved = "";
    await resources.setDefaultDirectory(
      join(root, "after"),
      async (path) => {
        saved = path;
      },
      signal,
    );
    const after = await resources.allocate();
    expect(after.path).toContain(join(root, "after"));
    expect(saved).toBe(resources.defaultDirectory());
    expect(
      resources.list().find((resource) => resource.id === before.id)?.path,
    ).toBe(before.path);
  } finally {
    await resources.flush();
    resources.close();
    await rm(root, { recursive: true, force: true });
  }
});
