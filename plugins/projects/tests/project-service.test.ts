import { describe, expect, it, vi } from "vitest";
import {
  ProjectService,
  type ProjectCatalogState,
  type ProjectRepository,
} from "../src/project-service";

const resource = {
  id: "11111111-1111-4111-8111-111111111111",
  path: "/default",
  managed: true,
  createdAt: "2026-11-01T00:00:00.000Z",
};
function setup(repository: ProjectRepository) {
  const workspaces = {
    allocate: vi.fn(async () => resource),
    register: vi.fn(async ({ path }: { path: string }) => ({
      ...resource,
      id: "22222222-2222-4222-8222-222222222222",
      path,
    })),
    create: vi.fn(async () => resource),
    resolve: vi.fn(async () => resource),
  };
  return { service: new ProjectService(repository, workspaces), workspaces };
}

describe("project catalog persistence boundaries", () => {
  it("persists an empty catalog without allocating a workspace", async () => {
    const save = vi.fn(async (_state: ProjectCatalogState) => {});
    const { service, workspaces } = setup({
      load: async () => undefined,
      save,
    });
    await service.initialize();
    expect(service.snapshot()).toEqual({ activeId: "", items: [] });
    expect(save).toHaveBeenCalledWith({ activeId: "", items: [] });
    expect(workspaces.allocate).not.toHaveBeenCalled();
    expect(workspaces.register).not.toHaveBeenCalled();
  });

  it("selects a remaining project after removal and allows removing the last one", async () => {
    const { service, workspaces } = setup({
      load: async () => undefined,
      save: async () => {},
    });
    await service.initialize();
    await service.importDirectory("/one");
    const first = service.snapshot().activeId;
    workspaces.register.mockResolvedValueOnce({ ...resource, path: "/two" });
    await service.importDirectory("/two");
    const second = service.snapshot().activeId;
    await service.remove(second);
    expect(service.snapshot().activeId).toBe(first);
    expect(service.snapshot().items.map((item) => item.id)).toEqual([first]);
    await service.remove(first);
    expect(service.snapshot()).toEqual({ activeId: "", items: [] });
  });

  it("loads persisted resource references without allocating or probing directories", async () => {
    const saved: ProjectCatalogState = {
      activeId: "remote",
      items: [
        {
          id: "remote",
          name: "Remote",
          path: "ssh://offline/code",
          resourceId: "22222222-2222-4222-8222-222222222222",
          source: "ssh",
        },
      ],
      pendingPluginCleanupIds: ["removed"],
    };
    const save = vi.fn(async () => {});
    const { service, workspaces } = setup({ load: async () => saved, save });
    await Promise.all([service.initialize(), service.initialize()]);
    expect(service.get("remote").path).toBe("ssh://offline/code");
    await service.select("remote");
    await service.assertLocalDirectory("remote");
    expect(workspaces.allocate).not.toHaveBeenCalled();
    expect(workspaces.resolve).not.toHaveBeenCalled();
    expect(service.pendingPluginCleanupIds()).toEqual(["removed"]);
    expect(save).not.toHaveBeenCalled(); // Bootstrap and reselecting the active project leave storage alone.
    expect(() => service.get("independent")).toThrow();
  });

  it("does not publish an in-memory selection when persistence rejects the write", async () => {
    let fail = false;
    const { service } = setup({
      load: async () => undefined,
      save: async () => {
        if (fail) throw new Error("storage unavailable");
      },
    });
    await service.initialize();
    const changed = vi.fn();
    service.onChanged(changed);
    fail = true;
    await expect(service.importDirectory("/code")).rejects.toThrow(
      "storage unavailable",
    );
    expect(service.snapshot().activeId).toBe("");
    expect(service.snapshot().items).toHaveLength(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("drains accepted persistence before closing and rejects later allocations", async () => {
    let saved: ProjectCatalogState | undefined;
    let block: Promise<void> | undefined;
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { service, workspaces } = setup({
      load: async () => undefined,
      save: async (state) => {
        if (block) {
          entered();
          await block;
        }
        saved = structuredClone(state);
      },
    });
    await service.initialize();
    await service.importDirectory("/code");
    const id = service.snapshot().activeId;
    workspaces.register.mockClear();
    block = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = service.rename(id, "Saved before close");
    await started;
    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    await expect(service.importDirectory("/later")).rejects.toThrow("closed");
    expect(workspaces.register).not.toHaveBeenCalled();
    release();
    await Promise.all([write, closing]);
    expect(saved?.items[0]?.name).toBe("Saved before close");
    await expect(service.rename(id, "too late")).rejects.toThrow("closed");
  });
});
