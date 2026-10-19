import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginCommandExecution } from "@modera/contracts";
const native = vi.hoisted(() => ({ save: vi.fn(), confirm: vi.fn() }));
vi.mock("electron", () => ({
  BrowserWindow: { getFocusedWindow: () => ({ isDestroyed: () => false }) },
  dialog: { showSaveDialog: native.save, showMessageBox: native.confirm },
}));
import { saveFileAs } from "../apps/desktop/src/main/plugins/files/file-save-as";
const roots: string[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  native.confirm.mockResolvedValue({ response: 1 });
});
afterEach(async () => {
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "modera-save-as-"));
  roots.push(root);
  const project = join(root, "project"),
    outside = join(root, "outside");
  await mkdir(project);
  await mkdir(outside);
  const source = join(project, "source.txt"),
    target = join(outside, "copy.txt");
  await writeFile(source, "original");
  const info = await stat(source);
  const controller = new AbortController();
  const execution = {
    request: { locale: "en" },
    context: { signal: controller.signal },
  } as PluginCommandExecution;
  native.save.mockResolvedValue({ canceled: false, filePath: target });
  const input = {
    path: source,
    expectedVersion: `${info.mtimeMs}:${info.size}`,
  };
  const authorize = vi.fn(async () => {
    controller.signal.throwIfAborted();
    return source;
  });
  const save = (content?: string) =>
    saveFileAs(
      { ...input, ...(content === undefined ? {} : { content }) },
      execution,
      controller.signal,
      authorize,
    );
  return { source, target, outside, controller, authorize, save };
}
it("exports the draft outside the project without changing the original", async () => {
  const f = await fixture();
  await expect(f.save("draft")).resolves.toMatchObject({
    saved: true,
    sourceReplaced: false,
  });
  expect(await readFile(f.source, "utf8")).toBe("original");
  expect(await readFile(f.target, "utf8")).toBe("draft");
  expect(f.authorize.mock.calls.length).toBeGreaterThan(1);
  expect(await readdir(f.outside)).toEqual(["copy.txt"]);
});
it("cancellation and declined replacement leave both files untouched", async () => {
  const f = await fixture();
  native.save.mockResolvedValueOnce({ canceled: true });
  await expect(f.save()).resolves.toEqual({ saved: false });
  await writeFile(f.target, "keep");
  native.confirm.mockResolvedValueOnce({ response: 0 });
  await expect(f.save("draft")).resolves.toEqual({ saved: false });
  expect(await readFile(f.target, "utf8")).toBe("keep");
  expect(await readFile(f.source, "utf8")).toBe("original");
});
it("requires replacement consent and rejects a target changed during consent", async () => {
  const f = await fixture();
  await writeFile(f.target, "keep");
  native.confirm.mockImplementationOnce(async () => {
    await writeFile(f.target, "another writer");
    return { response: 1 };
  });
  await expect(f.save("draft")).rejects.toThrow("修改");
  expect(native.confirm).toHaveBeenCalledOnce();
  expect(await readFile(f.target, "utf8")).toBe("another writer");
  expect(await readdir(f.outside)).toEqual(["copy.txt"]);
});
it("rechecks the source version after the system picker returns", async () => {
  const f = await fixture();
  native.save.mockImplementationOnce(async () => {
    await writeFile(f.source, "external source change");
    return { canceled: false, filePath: f.target };
  });
  await expect(f.save("draft")).rejects.toThrow("修改");
  expect(await readdir(f.outside)).toEqual([]);
});
it("revocation while the picker is open prevents all destination writes", async () => {
  const f = await fixture();
  native.save.mockImplementationOnce(async () => {
    f.controller.abort(new Error("Revoked"));
    return { canceled: false, filePath: f.target };
  });
  await expect(f.save()).rejects.toThrow("Revoked");
  expect(await readdir(f.outside)).toEqual([]);
});
