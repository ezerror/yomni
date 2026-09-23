import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectService } from "../apps/desktop/src/main/projects/project-service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "modera-project-test-"));
  roots.push(root);
  const file = join(root, "projects.json");
  const service = new ProjectService(file, join(root, "workspace"));
  await service.initialize();
  return { root, file, service };
}
describe("project catalog", () => {
  it("seeds Default, persists selection, deduplicates imports and removes only records", async () => {
    const { root, file, service } = await setup();
    expect(service.snapshot().items[0]).toMatchObject({
      id: "default",
      source: "builtin",
    });
    const directory = join(root, "code");
    await mkdir(directory);
    await service.importDirectory(directory);
    const id = service.snapshot().activeId;
    await service.importDirectory(directory);
    expect(service.snapshot().items).toHaveLength(2);
    await service.rename(id, "我的项目");
    const reopened = new ProjectService(file, join(root, "workspace"));
    await reopened.initialize();
    expect(reopened.get(id).name).toBe("我的项目");
    expect(reopened.snapshot().activeId).toBe(id);
    await reopened.remove(id);
    expect(reopened.snapshot().activeId).toBe("default");
    await reopened.importDirectory(directory); // User directory still exists.
    await expect(reopened.remove("default")).rejects.toThrow();
  });
  it("rejects invalid, missing and duplicate create paths without overwrites", async () => {
    const { root, service } = await setup();
    for (const name of ["..", "../outside", "CON", "a/b", "a\\b", "bad."]) {
      await expect(service.createDirectory(root, name)).rejects.toThrow();
    }
    await expect(
      service.importDirectory(join(root, "missing")),
    ).rejects.toThrow();
    await service.createDirectory(root, "new-project");
    await expect(
      service.createDirectory(root, "new-project"),
    ).rejects.toThrow();
    await expect(service.select("missing")).rejects.toThrow();
    expect(service.snapshot().items).toHaveLength(2);
  });
  it("serializes simultaneous writes without losing records", async () => {
    const { root, file, service } = await setup();
    await Promise.all([
      service.createDirectory(root, "one"),
      service.createDirectory(root, "two"),
    ]);
    expect(JSON.parse(await readFile(file, "utf8")).items).toHaveLength(3);
  });
});
