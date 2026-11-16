import { ProjectsClient } from "@yomni/plugin-sdk/projects";
import { afterEach, describe, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PluginManifest,
  PluginModule,
  Project,
  ProjectSnapshot,
  ServiceHandle,
} from "@yomni/contracts";
import { PluginRuntime } from "@yomni/plugin-host";
import { buildPlugin } from "@yomni/plugin-build";
import { WorkspaceResourceClient } from "@yomni/plugin-sdk/workspace-resources";

const require = createRequire(import.meta.url);
const READER = "example.project-reader";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
let built: Promise<Awaited<ReturnType<typeof buildPlugin>>[]> | undefined;
async function packages() {
  // Public package compiler and built entries exercise the normal SDK binding.
  return (built ??= (async () => {
    const workspace = await buildPlugin(
      fileURLToPath(new URL("../../workspaces/", import.meta.url)),
    );
    const projects = await buildPlugin(
      fileURLToPath(new URL("../", import.meta.url)),
    );
    return [workspace, projects];
  })());
}
async function fixture(
  root?: string,
  workspace: "active" | "disabled" | "missing" = "active",
) {
  const [workspacePackage, projectPackage] = await packages();
  root ??= await mkdtemp(join(tmpdir(), "yomni-project-resources-"));
  const directory = root;
  const storage = join(root, "yomni.app-projects");
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(directory, owner),
  );
  cleanups.push(async () => {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  for (const entry of workspace === "missing"
    ? [projectPackage!]
    : [projectPackage!, workspacePackage!]) {
    runtime.add({
      manifest: entry.manifest,
      load: async () => {
        const file = entry.output!;
        delete require.cache[require.resolve(file)];
        return require(file) as PluginModule;
      },
    });
  }
  let services: Readonly<Record<string, ServiceHandle>> = {};
  runtime.add({
    manifest: {
      id: READER,
      name: "Reader",
      apiVersion: 1,
      version: "1.0.0",
      main: "reader.js",
      declarations: {},
      permissions: [
        "yomni.app-projects.read",
        "yomni.app-projects.write",
        "yomni.workspace-resources.manage",
        "yomni.workspace-resources.use",
      ],
      consumes: {
        catalog: {
          contract: "yomni.projects.catalog",
          apiVersion: 1,
          autoBind: true,
        },
        operations: {
          contract: "yomni.projects.operations",
          apiVersion: 1,
          autoBind: true,
        },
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
      },
    },
    load: async () => ({
      activate: async (context) => {
        services = context.services!;
      },
    }),
  });
  const wanted = new Set([
    projectPackage!.manifest.id,
    READER,
    ...(workspace === "active" ? [workspacePackage!.manifest.id] : []),
  ]);
  await runtime.reconcile(wanted);
  return {
    root,
    storage,
    runtime,
    wanted,
    projectId: projectPackage!.manifest.id,
    workspaceId: workspacePackage!.manifest.id,
    catalog: services.catalog!,
    operations: services.operations!,
    resources: new WorkspaceResourceClient(
      services.resources!,
      services.leases!,
    ),
    currentResources: () =>
      new WorkspaceResourceClient(services.resources!, services.leases!),
  };
}
const snapshot = (owner: Awaited<ReturnType<typeof fixture>>) =>
  owner.catalog.call("list", {}) as Promise<ProjectSnapshot>;
const selected = async (owner: Awaited<ReturnType<typeof fixture>>) => {
  const state = await snapshot(owner);
  return state.items.find(
    (project) => project.id === state.activeId,
  )! as Project & { resourceId: string };
};

describe("project catalog with independent workspace resource owner", () => {
  it("starts empty, persists imported references and reopens without allocating", async () => {
    const first = await fixture();
    expect(
      first.runtime.available(first.projectId),
      JSON.stringify(first.runtime.list()),
    ).toBe(true);
    expect(await snapshot(first)).toEqual({ activeId: "", items: [] });
    expect(await first.resources.list()).toEqual([]);
    const imported = join(first.root, "imported");
    await mkdir(imported);
    await first.operations.call("importDirectory", {
      path: imported,
      displayName: "Owned project",
    });
    const project = await selected(first);
    await first.operations.call("importDirectory", { path: imported });
    expect((await snapshot(first)).items).toHaveLength(1);
    expect(await first.resources.list()).toHaveLength(1);
    const allocationRoot = join(first.root, first.workspaceId, "workspaces");
    const allocations = await readdir(allocationRoot);
    const catalogFile = join(first.storage, "catalog.json");
    const saved = await readFile(catalogFile, "utf8");
    await first.runtime.close();
    await expect(
      first.catalog.call("get", { id: project.id }),
    ).rejects.toThrow();
    const next = await fixture(first.root);
    expect(await selected(next)).toEqual(project);
    expect(await readdir(allocationRoot)).toEqual(allocations);
    expect(await readFile(catalogFile, "utf8")).toBe(saved);
    await expect(
      next.catalog.call("get", { id: "independent" }),
    ).rejects.toThrow();
    await expect(
      next.catalog.call("workspacePath", { id: project.id }),
    ).rejects.toThrow();
    await expect(
      next.operations.call("ensureWorkspace", {
        id: project.id,
        sessionId: "old",
      }),
    ).rejects.toThrow();
    expect(await next.catalog.call("snapshot", {})).not.toHaveProperty(
      "virtualProjects",
    );
  });

  it("revokes old capabilities when the required provider stops and reconnects to the same saved resources", async () => {
    const owner = await fixture();
    await owner.operations.call("createDirectory", {
      parent: owner.root,
      name: "code",
    });
    const project = await selected(owner);
    const lease = await owner.resources.acquire(project.resourceId);
    await owner.runtime.reconcile(new Set([owner.projectId, READER]));
    expect(owner.runtime.available(owner.projectId)).toBe(false);
    expect(lease.signal.aborted).toBe(true);
    expect(() => lease.path).toThrow();
    await expect(owner.catalog.call("list", {})).rejects.toThrow();
    await owner.runtime.reconcile(owner.wanted);
    expect(owner.runtime.available(owner.projectId)).toBe(true);
    expect(
      await owner.currentResources().resolve(project.resourceId),
    ).toMatchObject({ id: project.resourceId, path: project.path });
    expect(await owner.currentResources().list()).toHaveLength(1);
    await expect(owner.resources.resolve(project.resourceId)).rejects.toThrow();
    expect(lease.signal.aborted).toBe(true);
  });

  it("creates through the resource provider and serializes simultaneous catalog writes", async () => {
    const owner = await fixture();
    for (const name of ["..", "../outside", "CON", "a/b", "a\\b", "bad."])
      await expect(
        owner.operations.call("createDirectory", { parent: owner.root, name }),
      ).rejects.toThrow();
    await Promise.all(
      ["one", "two"].map((name) =>
        owner.operations.call("createDirectory", { parent: owner.root, name }),
      ),
    );
    expect((await snapshot(owner)).items).toHaveLength(2);
    expect(await owner.resources.list()).toHaveLength(2);
    await expect(
      owner.operations.call("createDirectory", {
        parent: owner.root,
        name: "one",
      }),
    ).rejects.toThrow();
    expect(
      JSON.parse(await readFile(join(owner.storage, "catalog.json"), "utf8"))
        .items,
    ).toHaveLength(2);
  });

  it("relocates a reference without changing project identity or deleting either directory", async () => {
    const owner = await fixture();
    const original = join(owner.root, "original");
    await mkdir(original);
    await owner.operations.call("importDirectory", {
      path: original,
      displayName: "Stable name",
    });
    const before = await selected(owner);
    const moved = join(owner.root, "renamed");
    await rename(original, moved);
    await expect(
      owner.catalog.call("assertLocalDirectory", { id: before.id }),
    ).rejects.toThrow();
    await owner.operations.call("relocate", { id: before.id, path: moved });
    const after = await selected(owner);
    expect(after).toMatchObject({
      id: before.id,
      name: before.name,
      path: moved,
    });
    expect(after.resourceId).not.toBe(before.resourceId);
    await expect(
      owner.catalog.call("assertLocalDirectory", { id: before.id }),
    ).resolves.toBeUndefined();
    await expect(
      owner.operations.call("relocate", {
        id: before.id,
        path: join(owner.root, "missing"),
      }),
    ).rejects.toThrow();
    await owner.operations.call("createDirectory", {
      parent: owner.root,
      name: "other",
    });
    const otherProject = await selected(owner);
    await owner.operations.call("select", { id: before.id });
    await expect(
      owner.operations.call("relocate", {
        id: before.id,
        path: otherProject.path,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await selected(owner)).toEqual(after);
    await owner.runtime.close();
    const next = await fixture(owner.root);
    expect(await selected(next)).toEqual(after);
  });

  it("keeps leases independent and rejects resource removal while in use, while catalog deletion preserves files", async () => {
    const owner = await fixture();
    const path = join(owner.root, "user-code");
    await mkdir(path);
    await writeFile(join(path, "kept.txt"), "kept");
    await owner.operations.call("importDirectory", { path });
    const project = await selected(owner);
    const first = await owner.resources.acquire(project.resourceId);
    const second = await owner.resources.acquire(project.resourceId);
    first.release();
    expect(second.signal.aborted).toBe(false);
    await expect(
      owner.resources.remove(project.resourceId),
    ).rejects.toMatchObject({ code: "BUSY" });
    await owner.operations.call("remove", { id: project.id });
    expect((await snapshot(owner)).items).toHaveLength(0);
    expect(await owner.catalog.call("pendingCleanup", {})).toEqual([
      project.id,
    ]);
    expect(await owner.resources.busy(project.resourceId)).toEqual({
      busy: true,
      leases: 1,
    });
    second.release();
    await owner.resources.remove(project.resourceId);
    expect(await readFile(join(path, "kept.txt"), "utf8")).toBe("kept");
    await owner.operations.call("acknowledgeCleanup", { id: project.id });
    expect(await owner.catalog.call("pendingCleanup", {})).toEqual([]);
  });

  it.each(["missing", "disabled"] as const)(
    "blocks projects before allocation when required workspace provider is %s",
    async (mode) => {
      const owner = await fixture(undefined, mode);
      expect(owner.runtime.available(owner.projectId)).toBe(false);
      const state = owner.runtime
        .list()
        .find((entry) => entry.manifest.id === owner.projectId)!;
      expect(state.error).toContain(
        mode === "missing"
          ? "yomni.workspaces.resources"
          : "yomni.workspace-resources",
      );
      await expect(
        readFile(join(owner.storage, "catalog.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("publishes the same saved projection and cleanup receipts in snapshots and events", async () => {
    const owner = await fixture();
    const path = join(owner.root, "events");
    await mkdir(path);
    await owner.operations.call("importDirectory", { path });
    const project = await selected(owner);
    const controller = new AbortController();
    const events = owner.catalog.subscribe("changed", {
      signal: controller.signal,
    });
    const changed = events.next();
    await owner.operations.call("remove", { id: project.id });
    expect((await changed).value).toEqual(
      await owner.catalog.call("snapshot", {}),
    );
    expect((await owner.catalog.call("snapshot", {})) as object).toHaveProperty(
      "pendingCleanupIds",
      [project.id],
    );
    controller.abort();
    await events.return?.();
  });

  it("rejects corrupt catalog data without allocating a replacement resource", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-project-invalid-"));
    await mkdir(join(root, "yomni.app-projects"));
    const file = join(root, "yomni.app-projects", "catalog.json");
    const old = JSON.stringify({
      activeId: "missing",
      items: [],
    });
    await writeFile(file, old);
    const owner = await fixture(root);
    expect(owner.runtime.available(owner.projectId)).toBe(false);
    expect(await readFile(file, "utf8")).toBe(old);
    expect(await readdir(join(root, owner.workspaceId, "workspaces"))).toEqual(
      [],
    );
  });

  it("retains its writer until an upper-domain finalizer commits through a completion lease", async () => {
    const owner = await fixture();
    await owner.operations.call("createDirectory", {
      parent: owner.root,
      name: "finalizer",
    });
    const project = await selected(owner);
    const finisher: PluginManifest = {
      id: "example.project-finalizer",
      name: "Finalizer",
      apiVersion: 1,
      version: "1.0.0",
      main: "finalizer.js",
      permissions: ["yomni.app-projects.write"],
      declarations: {},
      consumes: {
        operations: {
          contract: "yomni.projects.operations",
          apiVersion: 1,
          autoBind: true,
        },
      },
    };
    owner.runtime.add({
      manifest: finisher,
      load: async () => ({
        activate: async (context) => {
          context.lifetime.finalize(async (lease) => {
            await Promise.resolve();
            lease.assertActive();
            await context.services!.operations!.call(
              "rename",
              { id: project.id, name: "Finalized project" },
              { signal: lease.signal },
            );
          });
        },
      }),
    });
    await owner.runtime.reconcile(new Set([...owner.wanted, finisher.id]));
    await owner.runtime.close();
    expect(
      owner.runtime.list().find((entry) => entry.manifest.id === finisher.id)
        ?.error,
    ).toBeUndefined();
    expect(
      JSON.parse(await readFile(join(owner.storage, "catalog.json"), "utf8"))
        .items[0].name,
    ).toBe("Finalized project");
  });
});

it("exposes project appearance through the public SDK and enforces the existing project scope", async () => {
  const owner = await fixture();
  const client = new ProjectsClient(owner.catalog, owner.operations);
  await client.importDirectory(owner.root, "SDK project", undefined, {
    icon: "rocket",
    color: "teal",
  });
  const project = await selected(owner);
  expect(project.appearance).toEqual({ icon: "rocket", color: "teal" });
  await client.update(project.id, {
    name: "Edited",
    appearance: { icon: "book", color: "purple" },
  });
  expect(await client.get(project.id)).toMatchObject({
    name: "Edited",
    appearance: { icon: "book", color: "purple" },
  });
  await expect(
    client.update(project.id, { name: "Wrong scope" }, { projectId: "other" }),
  ).rejects.toThrow(/scope/i);
  expect((await client.get(project.id)).name).toBe("Edited");
});
