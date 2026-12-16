import { afterEach, beforeEach, it, expect } from "vitest";
import { mkdtemp, writeFile, readFile, rm, access, chmod, link, lstat, mkdir, readdir, rmdir, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { workspaceInstructions } from "../src/protocols/acp-folder-context";

let root: string, path: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-acp-folder-"));
  path = join(root, "QWEN.md");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const rules = (text?: string, signal = new AbortController().signal) =>
  workspaceInstructions(root, "QWEN.md", text, signal);

it("lets overlapping goals share rules and waits for the last reader before switching modes", async () => {
  const [a, b] = await Promise.all([rules("first"), rules("first")]);
  const controller = new AbortController();
  const wait = rules(undefined, controller.signal);
  const rejected = expect(wait).rejects.toThrow(/aborted/);
  await a.release();
  await a.release();
  expect((await readFile(path, "utf8")).match(/first/g)).toHaveLength(1);
  controller.abort();
  await rejected;
  const next = rules();
  await b.release();
  const normal = await next;
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
  await normal.release();
});
it("preserves manual changes inside a generated block across later runs", async () => {
  const a = await rules("first");
  const changed = (await readFile(path, "utf8")).replace(
    "first",
    "my manual edits",
  );
  await writeFile(path, changed);
  await a.release();
  expect(await readFile(path, "utf8")).toEqual(changed);
  const b = await rules("second");
  expect(await readFile(path, "utf8")).toContain("my manual edits");
  await b.release();
  expect(await readFile(path, "utf8")).toEqual(changed);
});
it.each([
  "",
  "prior",
  "prior  \n",
  "before\r\n\r\n",
  "中文\n<!-- yomni:begin -->\nnotes",
])("preserves exact bytes %j", async (body) => {
  await writeFile(path, body);
  const a = await rules("goal");
  await a.release();
  expect(await readFile(path, "utf8")).toEqual(body);
});

it("refuses to write project context through a linked directory", async () => {
  const parent = join(root, "workspace");
  const outside = join(root, "separate");
  await Promise.all([mkdir(parent), mkdir(outside)]);
  const link = join(parent, ".kimi-code");
  await symlink(outside, link, process.platform === "win32" ? "junction" : "dir");
  try {
    await expect(workspaceInstructions(parent, ".kimi-code/AGENTS.md", "temporary",
      new AbortController().signal)).rejects.toThrow(/rule file/);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  } finally { await unlink(link); }
});

it.each(["present", "absent"])("leaves a %s link target alone before and after retry", async status => {
  // Directory junctions are available on Windows without developer mode.
  const target = join(root, "original");
  const exists = status === "present";
  if (process.platform === "win32") {
    await mkdir(target);
    await symlink(target, path, "junction");
    if (!exists) await rmdir(target);
  } else {
    if (exists) await writeFile(target, "existing text");
    await symlink(target, path, "file");
  }
  try {
    await expect(rules("temporary")).rejects.toThrow(/rule file/);
    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    if (!exists) await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
    else if (process.platform === "win32") expect(await readdir(target)).toEqual([]);
    else expect(await readFile(target, "utf8")).toBe("existing text");
  } finally { await unlink(path); }
  const next = await rules("next");
  await next.release();
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves an existing linked file and both names", async () => {
  const other = join(root, "AGENTS.md");
  await writeFile(other, "Important rules.\n");
  await link(other, path);
  await expect(rules("temporary")).rejects.toThrow(/rule file/);
  const first = await lstat(other);
  expect((await lstat(path)).ino).toBe(first.ino);
  expect(first.nlink).toBe(2);
  expect(await readFile(other, "utf8")).toBe("Important rules.\n");
});

if (process.platform !== "win32") {
  it.each(["My own rules.\n", "<!-- yomni:begin -->\noriginal\n<!-- yomni:end -->\n"])(
    "makes a world-readable context file private while it carries instructions (%s)", async original => {
      await writeFile(path, original);
      await chmod(path, 0o644);
      const lease = await rules("temporary");
      try {
        expect(await readFile(path, "utf8")).toContain("temporary");
        expect((await lstat(path)).mode & 0o777).toBe(0o600);
      } finally { await lease.release(); }
      expect(await readFile(path, "utf8")).toBe(original);
    },
  );
}
