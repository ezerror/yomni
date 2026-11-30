import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { JsonProjectRepository } from "../src/json-project-repository";
import {
  ProjectService,
  type ProjectCatalogState,
} from "../src/project-service";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});
const workspace = () => {
  const ids = new Map<string, string>();
  const resource = (path: string) => {
    if (!ids.has(path)) ids.set(path, randomUUID());
    return {
      id: ids.get(path)!,
      path,
      managed: false,
      createdAt: "2026-11-15T00:00:00Z",
    };
  };
  return {
    register: vi.fn(async ({ path }: { path: string }) => resource(path)),
    create: vi.fn(async ({ parent, name }: { parent: string; name: string }) =>
      resource(parent + "/" + name),
    ),
    resolve: vi.fn(async () => resource("/unused")),
  };
};
it("persists local, created and SSH project appearance and broadcasts atomic edits", async () => {
  const path = await mkdtemp(join(tmpdir(), "yomni-appearance-"));
  directories.push(path);
  const repository = new JsonProjectRepository(join(path, "catalog.json"));
  const resources = workspace(),
    service = new ProjectService(repository, resources);
  await service.initialize();
  const appearance = { icon: "rocket", color: "teal" };
  await service.createDirectory("/code", "Yomni", undefined, appearance);
  await service.importDirectory("/existing", "Existing", undefined, appearance);
  await service.importDirectory(
    "ssh://connection/home/code",
    "Remote",
    undefined,
    appearance,
  );
  const remote = service.snapshot().activeId;
  const changed = vi.fn();
  service.onChanged(changed);
  await service.updateDetails(remote, {
    name: "Remote edited",
    appearance: { icon: "book", color: "purple" },
  });
  expect(changed).toHaveBeenCalledOnce();
  expect(
    changed.mock.calls[0]![0].snapshot.items.find(
      (item: { id: string }) => item.id === remote,
    ),
  ).toMatchObject({
    name: "Remote edited",
    appearance: { icon: "book", color: "purple" },
  });
  await service.close();
  const reopened = new ProjectService(repository, resources);
  await reopened.initialize();
  expect(reopened.snapshot().items).toHaveLength(3);
  expect(reopened.get(remote)).toMatchObject({
    name: "Remote edited",
    source: "ssh",
    appearance: { icon: "book", color: "purple" },
  });
  const external = reopened.get(remote).appearance as {
    icon: string;
    color: string;
  };
  external.color = "red";
  expect(reopened.get(remote).appearance?.color).toBe("purple");
  expect(
    reopened
      .snapshot()
      .items.filter((item) => item.source === "local")
      .every((item) => item.appearance?.icon === "rocket"),
  ).toBe(true);
  // Re-adding an existing directory selects it without overwriting its custom identity.
  await reopened.importDirectory(
    "ssh://connection/home/code",
    "Other",
    undefined,
    appearance,
  );
  expect(reopened.get(remote).name).toBe("Remote edited");
  expect(reopened.get(remote).appearance?.color).toBe("purple");
  await reopened.close();
});
it("keeps existing projects without appearance and accepts future presentation keys", async () => {
  const resources = workspace();
  const saved: ProjectCatalogState = {
    activeId: "old",
    items: [
      {
        id: "old",
        name: "Old",
        path: "/old",
        resourceId: "saved",
        source: "local",
      },
    ],
  };
  const service = new ProjectService(
    { load: async () => saved, save: async () => {} },
    resources,
  );
  await service.initialize();
  expect(service.get("old").appearance).toBeUndefined();
  await service.updateDetails("old", {
    appearance: { icon: "future-icon", color: "future-color" },
  });
  expect(service.get("old").appearance?.icon).toBe("future-icon");
  expect(resources.resolve).not.toHaveBeenCalled();
  await service.close();
});
it("does not publish a partial name or icon edit when persistence fails", async () => {
  let fail = false;
  const service = new ProjectService(
    {
      load: async () => undefined,
      save: async () => {
        if (fail) throw new Error("offline");
      },
    },
    workspace(),
  );
  await service.initialize();
  await service.importDirectory("/original", "Original");
  const id = service.snapshot().activeId,
    changed = vi.fn();
  service.onChanged(changed);
  fail = true;
  await expect(
    service.updateDetails(id, {
      name: "Changed",
      appearance: { icon: "star", color: "blue" },
      path: "/replacement",
    }),
  ).rejects.toThrow("offline");
  expect(service.get(id)).toMatchObject({
    name: "Original",
    path: "/original",
  });
  expect(service.get(id).appearance).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
  await service.close();
});

it("saves local directory and appearance together without rebinding SSH or another project", async () => {
  const resources = workspace();
  const service = new ProjectService(
    { load: async () => undefined, save: async () => {} },
    resources,
  );
  await service.initialize();
  await service.importDirectory("/original", "Original");
  const original = service.get(service.snapshot().activeId);
  await service.importDirectory("/used", "Other");
  await service.importDirectory("ssh://connection/home/code", "Remote");
  const remote = service.snapshot().activeId;
  const changed = vi.fn();
  service.onChanged(changed);

  await expect(
    service.updateDetails(original.id, { name: "Conflict", path: "/used" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    service.updateDetails(remote, { name: "Conflict", path: "/replacement" }),
  ).rejects.toMatchObject({ code: "INVALID_STATE" });
  expect(service.get(original.id)).toEqual(original);
  expect(service.get(remote).name).toBe("Remote");
  expect(changed).not.toHaveBeenCalled();

  const appearance = { icon: "star", color: "blue" };
  await service.updateDetails(original.id, {
    name: "Changed",
    path: "/replacement",
    appearance,
  });
  const updated = service.get(original.id);
  expect(updated).toMatchObject({
    name: "Changed",
    path: "/replacement",
    appearance,
  });
  expect(updated.resourceId).not.toBe(original.resourceId);
  expect(changed).toHaveBeenCalledOnce();
  await service.close();
});
