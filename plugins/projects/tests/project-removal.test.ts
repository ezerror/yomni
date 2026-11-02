import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ProjectRemovalService } from "../src/project-removal";
import { ProjectService } from "../src/project-service";
import { JsonProjectRepository } from "../src/json-project-repository";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pal-project-removal-"));
  const file = join(root, "projects.json");
  const defaultPath = join(root, "default");
  await mkdir(defaultPath);
  const repository = new JsonProjectRepository(file);
  let failSave = false;
  const projects = new ProjectService(
    {
      load: () => repository.load(),
      save: async (state) => {
        if (failSave) throw new Error("catalog unavailable");
        await repository.save(state);
      },
    },
    {
      allocate: async () => ({
        id: "default-resource",
        path: defaultPath,
        managed: true,
        createdAt: "",
      }),
      register: async ({ path }) => ({
        id: "imported-resource",
        path,
        managed: false,
        createdAt: "",
      }),
      create: async () => {
        throw new Error("No directory creation in this test");
      },
      resolve: async () => {
        throw new Error("No resource resolution in this test");
      },
    },
  );
  await projects.initialize();
  cleanup.push(async () => {
    await projects.close();
    await rm(root, { recursive: true, force: true });
  });
  const imported = join(root, "work");
  await mkdir(imported);
  await projects.importDirectory(imported);
  const id = projects.snapshot().activeId;
  const plugins = { forgetProject: vi.fn(async (_projectId: string) => {}) };
  return {
    projects,
    file,
    id,
    plugins,
    removal: new ProjectRemovalService(projects, plugins),
    failCatalogSave: () => {
      failSave = true;
    },
  };
}

it("acknowledges durable cleanup when another catalog writer records the removal", async () => {
  const { projects, file, id, plugins, removal } = await fixture();
  const observed: string[][] = [];
  const failures: unknown[] = [];
  const unsubscribe = projects.onChanged(() => {
    observed.push([...projects.pendingPluginCleanupIds()]);
    void removal.replayPending().catch((cause) => failures.push(cause));
  });
  try {
    await projects.removeForPluginCleanup(id);
    await vi.waitFor(() => expect(observed).toContainEqual([id]));
    await vi.waitFor(() =>
      expect(plugins.forgetProject).toHaveBeenCalledWith(id),
    );
    await vi.waitFor(async () =>
      expect(
        JSON.parse(await readFile(file, "utf8")).pendingPluginCleanupIds,
      ).toEqual([]),
    );
    expect(projects.pendingPluginCleanupIds()).toEqual([]);
    expect(failures).toEqual([]);
  } finally {
    unsubscribe();
  }
});

it("does not run lifecycle cleanup if project removal cannot be persisted", async () => {
  const { projects, id, plugins, removal, failCatalogSave } = await fixture();
  failCatalogSave();
  await expect(removal.remove(id)).rejects.toThrow("catalog unavailable");
  expect(projects.get(id).id).toBe(id);
  expect(plugins.forgetProject).not.toHaveBeenCalled();
});

it("removes the project without any session lookup dependency", async () => {
  const { projects, id, plugins, removal } = await fixture();
  await removal.remove(id);
  expect(projects.snapshot().items.map((item) => item.id)).toEqual(["default"]);
  expect(plugins.forgetProject).toHaveBeenCalledWith(id);
});

it("removes only the project record and then forgets plugin project state", async () => {
  const { projects, id, plugins, removal } = await fixture();
  await removal.remove(id);
  expect(projects.snapshot().items.map((item) => item.id)).toEqual(["default"]);
  expect(projects.snapshot().activeId).toBe("default");
  expect(plugins.forgetProject).toHaveBeenCalledWith(id);
  expect(projects.pendingPluginCleanupIds()).toEqual([]);
});

it("keeps failed plugin cleanup pending and replays it without restoring the project", async () => {
  const { projects, id, plugins, removal } = await fixture();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  plugins.forgetProject.mockRejectedValueOnce(new Error("storage unavailable"));
  try {
    await removal.remove(id);
    expect(projects.snapshot().items.map((item) => item.id)).toEqual([
      "default",
    ]);
    expect(projects.pendingPluginCleanupIds()).toEqual([id]);
    await removal.replayPending();
    expect(plugins.forgetProject).toHaveBeenCalledTimes(2);
    expect(projects.pendingPluginCleanupIds()).toEqual([]);
  } finally {
    warning.mockRestore();
  }
});

it("preserves the builtin project protection", async () => {
  const { projects, plugins, removal } = await fixture();
  await expect(removal.remove("default")).rejects.toMatchObject({
    code: "INVALID_STATE",
    source: "project-catalog",
  });
  expect(projects.get("default").id).toBe("default");
  expect(plugins.forgetProject).not.toHaveBeenCalled();
});
