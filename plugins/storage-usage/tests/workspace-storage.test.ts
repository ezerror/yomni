import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { workspaceStorageUsage } from "../src/workspace-storage";

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(
    join(await realpath(tmpdir()), "yomni-workspace-usage-"),
  );
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function catalog(path: string, source = "local") {
  return { call: vi.fn(async () => ({ id: "project", path, source })) };
}

it("counts actual nested file lengths while skipping directory junctions", async () => {
  const root = join(scratch, "workspace");
  const outside = join(scratch, "outside");
  await mkdir(join(root, "nested"), { recursive: true });
  await mkdir(outside);
  await writeFile(join(root, "first.txt"), "123");
  await writeFile(join(root, "nested", "second.txt"), "67890");
  await writeFile(join(outside, "ignored.txt"), "should never count");
  await symlink(outside, join(root, "linked"), "junction");
  const projects = catalog(root);
  const signal = new AbortController().signal;

  await expect(
    workspaceStorageUsage(projects, "project", signal),
  ).resolves.toEqual({
    bytes: 8,
    measuredAt: expect.any(Number),
  });
  expect(projects.call).toHaveBeenCalledExactlyOnceWith(
    "get",
    { id: "project" },
    { projectId: "project", signal },
  );
});

it("reports unavailable for remote, missing, unregistered and linked roots", async () => {
  const root = join(scratch, "workspace");
  const link = join(scratch, "linked");
  await mkdir(root);
  await mkdir(join(root, "nested"));
  await symlink(root, link, "junction");
  const signal = new AbortController().signal;
  for (const projects of [
    undefined,
    catalog(root, "ssh"),
    catalog(join(scratch, "missing")),
    catalog(link),
    catalog(join(link, "nested")),
  ]) {
    await expect(
      workspaceStorageUsage(projects, "project", signal),
    ).resolves.toEqual({ unavailable: true });
  }
});

it("stops when the request is cancelled before scanning the directory", async () => {
  const controller = new AbortController();
  const projects = catalog(scratch);
  projects.call.mockImplementationOnce(async () => {
    controller.abort(new Error("request cancelled"));
    return { id: "project", path: scratch, source: "local" };
  });
  await expect(
    workspaceStorageUsage(projects, "project", controller.signal),
  ).rejects.toThrow("request cancelled");
});
