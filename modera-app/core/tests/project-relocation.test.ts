import { mkdtemp, mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import { JsonProjectRepository } from "../apps/desktop/src/main/infrastructure/json-project-repository";
import { NodeWorkspaceDirectory } from "../apps/desktop/src/main/infrastructure/node-workspace-directory";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "modera-relocate-"));
  roots.push(root);
  const file = join(root, "projects.json");
  const service = new ProjectService(
    new JsonProjectRepository(file),
    join(root, "default"),
    new NodeWorkspaceDirectory(),
  );
  await service.initialize();
  const original = join(root, "original");
  await mkdir(original);
  await service.importDirectory(original);
  return { root, file, original, service, id: service.snapshot().activeId };
}
it("reports renamed directories and relinks the original project without changing its identity", async () => {
  const { root, original, service, id, file } = await setup();
  const moved = join(root, "renamed");
  const before = service.get(id);
  await rename(original, moved);
  await expect(service.assertLocalDirectory(id)).rejects.toMatchObject({
    code: "NOT_FOUND",
    source: "project-directory",
  });
  await service.relocate(id, moved);
  expect(service.get(id)).toMatchObject({ id, name: before.name });
  await expect(service.assertLocalDirectory(id)).resolves.toBeUndefined();
  expect(service.snapshot().items).toHaveLength(2);
  const reopened = new ProjectService(
    new JsonProjectRepository(file),
    join(root, "default"),
    new NodeWorkspaceDirectory(),
  );
  await reopened.initialize();
  expect(reopened.get(id).path).toBe(service.get(id).path);
});
it("rejects missing and already-bound replacement folders without changing the project", async () => {
  const { root, service, id } = await setup();
  const before = service.get(id);
  await expect(service.relocate(id, join(root, "missing"))).rejects.toThrow();
  await expect(
    service.relocate(id, service.get("default").path),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(service.get(id)).toEqual(before);
  await expect(service.relocate("default", before.path)).rejects.toMatchObject({
    code: "INVALID_STATE",
  });
});
