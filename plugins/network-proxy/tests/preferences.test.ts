import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { NetworkPreferences } from "../src/preferences";
let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = "";
});
it("serializes preference writes and resolves system mode without leaving a previous custom environment", async () => {
  root = await mkdtemp(join(tmpdir(), "network-prefs-"));
  const configure = vi.fn(async () => {}),
    native = {
      status: async () => ({ platform: "linux", systemProxy: "" }),
      configure,
      probe: async () => ({ status: 200 }),
    };
  const service = new NetworkPreferences(root, native);
  await service.initialize();
  await Promise.all([
    service.save({ mode: "custom", url: "http://proxy.example:7890" }),
    service.save({ mode: "direct" }),
    service.save({ mode: "system" }),
  ]);
  expect(service.snapshot().settings).toEqual({ mode: "system" });
  expect(configure.mock.calls.at(-1)).toEqual([
    { proxy: { mode: "system" }, environment: null },
  ]);
  expect(
    JSON.parse(await readFile(join(root, "preferences.json"), "utf8")),
  ).toEqual({ mode: "system" });
  await expect(
    service.save({ mode: "custom", url: "invalid" }),
  ).rejects.toThrow();
  expect(await service.test({ mode: "direct" })).toEqual({ ok: true });
});
