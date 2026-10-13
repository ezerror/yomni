import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectService } from "../apps/desktop/src/main/projects/project-service";
import { JsonProjectRepository } from "../apps/desktop/src/main/infrastructure/json-project-repository";
import { NodeWorkspaceDirectory } from "../apps/desktop/src/main/infrastructure/node-workspace-directory";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "modera-project-test-"));
  roots.push(root);
  const file = join(root, "projects.json");
  const service = new ProjectService(
    new JsonProjectRepository(file),
    join(root, "workspace"),
    new NodeWorkspaceDirectory(),
  );
  await service.initialize();
  return { root, file, service };
}
describe("project catalog", () => {
  it("prepares saved SSH workspaces without probing an offline server, including after restart", async () => {
    const { root, file } = await setup();
    const directories = new NodeWorkspaceDirectory();
    const resolve = vi.spyOn(directories, "resolve");
    const remote = "ssh://profile/opt/component";
    resolve.mockResolvedValueOnce(remote);
    const repository = new JsonProjectRepository(file);
    const service = new ProjectService(
      repository,
      join(root, "workspace"),
      directories,
    );
    await service.initialize();
    await service.importDirectory(remote);
    const id = service.snapshot().activeId;
    expect(resolve).toHaveBeenCalledOnce();
    resolve.mockRejectedValue(new Error("ECONNREFUSED"));
    resolve.mockClear();
    const reopened = new ProjectService(
      repository,
      join(root, "workspace"),
      directories,
    );
    await reopened.initialize();
    for (const project of [service, reopened]) {
      await project.select(id);
      expect(await project.ensureWorkspace(id, "new-conversation")).toBe(
        remote,
      );
      expect(await project.ensureWorkspace(id, "existing-conversation")).toBe(
        remote,
      );
    }
    expect(resolve).not.toHaveBeenCalled();
    await expect(
      reopened.importDirectory("ssh://profile/missing"),
    ).rejects.toThrow("ECONNREFUSED");
    await expect(
      reopened.ensureWorkspace("missing", "session"),
    ).rejects.toThrow("项目不存在");
  });
  it("derives independent workspaces from the canonical Default directory instead of its input alias", async () => {
    const { root } = await setup();
    const alias = join(root, "alias", "workspace");
    const canonical = join(root, "canonical", "workspace");
    const repository = new JsonProjectRepository(
      join(root, "canonical-projects.json"),
    );
    const directories = new NodeWorkspaceDirectory();
    directories.ensure = async (path) => (path === alias ? canonical : path);
    const service = new ProjectService(repository, alias, directories);
    await service.initialize();
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const expected = join(
      root,
      "canonical",
      "conversation-workspaces",
      sessionId,
    );
    expect(service.workspacePath("independent", sessionId)).toBe(expected);
    expect(await service.ensureWorkspace("independent", sessionId)).toBe(
      expected,
    );
    const reopened = new ProjectService(repository, alias, directories);
    await reopened.initialize();
    expect(reopened.workspacePath("independent", sessionId)).toBe(expected);
  });
  it("independent conversations have UUID-bound directories, never the shared Default path", async () => {
    const { service, file, root } = await setup();
    const first = "11111111-1111-4111-8111-111111111111";
    const second = "22222222-2222-4222-8222-222222222222";
    expect(service.workspacePath("independent")).toBeUndefined();
    expect(() => service.workspacePath("independent", "../outside")).toThrow();
    const a = await service.ensureWorkspace("independent", first);
    const b = await service.ensureWorkspace("independent", second);
    expect(a).not.toBe(b);
    expect(a).not.toBe(service.get("default").path);
    expect(service.workspacePath("default", first)).toBe(
      service.get("default").path,
    );
    await service.select("independent");
    expect(service.snapshot().items).toHaveLength(1); // Virtual choice isn't a project record.
    const reopened = new ProjectService(
      new JsonProjectRepository(file),
      join(root, "workspace"),
      new NodeWorkspaceDirectory(),
    );
    await reopened.initialize();
    expect(reopened.snapshot().activeId).toBe("independent");
    expect(reopened.workspacePath("independent", first)).toBe(a);
    await expect(reopened.remove("independent")).rejects.toThrow();
  });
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
    const reopened = new ProjectService(
      new JsonProjectRepository(file),
      join(root, "workspace"),
      new NodeWorkspaceDirectory(),
    );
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
  it("persists project-removal cleanup intent atomically and hides it from renderer snapshots", async () => {
    const { root, file, service } = await setup();
    const directory = join(root, "code");
    await mkdir(directory);
    await service.importDirectory(directory);
    const id = service.snapshot().activeId;
    await service.removeForPluginCleanup(id);
    expect(service.snapshot()).not.toHaveProperty("pendingPluginCleanupIds");
    const reopened = new ProjectService(
      new JsonProjectRepository(file),
      join(root, "workspace"),
      new NodeWorkspaceDirectory(),
    );
    await reopened.initialize();
    expect(reopened.snapshot().items.map((item) => item.id)).toEqual([
      "default",
    ]);
    expect(reopened.pendingPluginCleanupIds()).toEqual([id]);
    await reopened.markPluginCleanupDone(id);
    expect(
      JSON.parse(await readFile(file, "utf8")).pendingPluginCleanupIds,
    ).toEqual([]);
  });
  it("does not publish an in-memory selection when the repository rejects the write", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-project-port-test-"));
    roots.push(root);
    let fail = false;
    const repository = {
      load: async (initial: import("@modera/contracts").ProjectSnapshot) =>
        initial,
      save: async () => {
        if (fail) throw new Error("storage unavailable");
      },
    };
    const service = new ProjectService(
      repository,
      join(root, "workspace"),
      new NodeWorkspaceDirectory(),
    );
    await service.initialize();
    const directory = join(root, "code");
    await mkdir(directory);
    fail = true;
    await expect(service.importDirectory(directory)).rejects.toThrow(
      "storage unavailable",
    );
    expect(service.snapshot().activeId).toBe("default");
    expect(service.snapshot().items).toHaveLength(1);
  });
});
