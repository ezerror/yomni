import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  measureStorage,
  StorageUsageService,
} from "../src/main/services/storage-usage-service";

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});
async function put(path: string, bytes: number) {
  const target = join(root, path);
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, Buffer.alloc(bytes));
}
describe("profile storage", () => {
  it("classifies each file once and skips directory links", async () => {
    root = await mkdtemp(join(tmpdir(), "pal-storage-"));
    for (const [path, bytes] of [
      ["data/conversations/conversations/a.json", 3],
      ["data/conversations/attachments/a/data", 5],
      ["data/plugins/storage/a/x", 7],
      ["workspaces/worktrees/a/x", 11],
      ["workspaces/task-worktrees/a/x", 13],
      ["workspaces/default/x", 17],
      ["runtime/electron/Local Storage/x", 19],
      ["cache/x", 23],
      ["logs/x", 29],
      ["data/settings/x", 31],
    ] as const)
      await put(path, bytes);
    await symlink(
      join(root, "data"),
      join(root, "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const result = await measureStorage(root);
    expect(
      Object.fromEntries(
        result.categories.map(({ category, bytes }) => [category, bytes]),
      ),
    ).toEqual({
      chats: 3,
      attachments: 5,
      plugins: 7,
      workspaces: 17,
      worktrees: 24,
      electron: 19,
      cache: 23,
      logs: 29,
      other: 31,
    });
    expect(result.totalBytes).toBe(158);
  });
  it("refreshes changed data and preserves the last measurement on failure", async () => {
    root = await mkdtemp(join(tmpdir(), "pal-storage-"));
    await put("data/conversations/a", 2);
    const service = new StorageUsageService(root);
    expect(service.read().status).toBe("scanning");
    await vi.waitFor(() => expect(service.read().status).toBe("ready"));
    expect(service.read().usage?.totalBytes).toBe(2);
    await put("cache/a", 5);
    expect(service.refresh().status).toBe("scanning");
    await vi.waitFor(() => expect(service.read().status).toBe("ready"));
    expect(service.read().usage?.totalBytes).toBe(7);
    await rm(root, { recursive: true, force: true });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    service.refresh();
    await vi.waitFor(() => expect(service.read().status).toBe("error"));
    expect(service.read().usage?.totalBytes).toBe(7);
    warning.mockRestore();
  });
});
