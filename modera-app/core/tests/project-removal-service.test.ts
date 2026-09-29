import { expect, it, vi } from "vitest";
import type { ProjectSnapshot } from "@modera/contracts";
import { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import { ProjectRemovalService } from "../apps/desktop/src/main/services/project-removal-service";

async function fixture() {
  let saved: ProjectSnapshot | undefined;
  const projects = new ProjectService(
    {
      load: async (initial) => saved ?? initial,
      save: async (snapshot) => { saved = structuredClone(snapshot); },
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
  const sessions = { hasPersistedSessions: vi.fn(async (_projectId: string) => false) };
  const plugins = { forgetProject: vi.fn(async (_projectId: string) => {}) };
  return { projects, id, sessions, plugins, removal: new ProjectRemovalService(projects, sessions, plugins) };
}

it("rejects removing a project with persisted sessions before changing its catalog or plugins", async () => {
  const { projects, id, sessions, plugins, removal } = await fixture();
  sessions.hasPersistedSessions.mockResolvedValue(true);
  await expect(removal.remove(id)).rejects.toMatchObject({
    code: "INVALID_STATE", source: "project-lifecycle", retryable: false,
  });
  expect(projects.get(id).id).toBe(id);
  expect(plugins.forgetProject).not.toHaveBeenCalled();
});

it("removes only the project record and then forgets plugin project state", async () => {
  const { projects, id, sessions, plugins, removal } = await fixture();
  await removal.remove(id);
  expect(sessions.hasPersistedSessions).toHaveBeenCalledWith(id);
  expect(projects.snapshot().items.map((item) => item.id)).toEqual(["default"]);
  expect(projects.snapshot().activeId).toBe("default");
  expect(plugins.forgetProject).toHaveBeenCalledWith(id);
});

it("preserves the builtin project protection", async () => {
  const { projects, plugins, removal } = await fixture();
  await expect(removal.remove("default")).rejects.toMatchObject({
    code: "INVALID_STATE", source: "project-catalog",
  });
  expect(projects.get("default").id).toBe("default");
  expect(plugins.forgetProject).not.toHaveBeenCalled();
});
