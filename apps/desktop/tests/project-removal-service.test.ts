import { expect, it, vi } from "vitest";
import type { ProjectSnapshot } from "@anypal/contracts";
import { ProjectService } from "../src/main/projects/project-service";
import { ProjectRemovalService } from "../src/main/services/project-removal-service";

async function fixture() {
  let saved: ProjectSnapshot | undefined;
  let failSave = false;
  const projects = new ProjectService(
    {
      load: async (initial) => saved ?? initial,
      save: async (snapshot) => {
        if (failSave) throw new Error("catalog unavailable");
        saved = structuredClone(snapshot);
      },
    },
    "D:/default",
    {
      ensure: async (path) => path,
      resolve: async (path) => path,
      create: async (parent, name) => `${parent}/${name}`,
      basename: (path) => path.split("/").at(-1) ?? path,
      samePath: (left, right) => left === right,
    },
  );
  await projects.initialize();
  await projects.importDirectory("D:/work");
  const id = projects.snapshot().activeId;
  const plugins = { forgetProject: vi.fn(async (_projectId: string) => {}) };
  return {
    projects,
    id,
    plugins,
    removal: new ProjectRemovalService(projects, plugins),
    failCatalogSave: () => {
      failSave = true;
    },
  };
}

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
