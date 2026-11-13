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

it("resolves application direct, custom, bypass and system PAC routes without reading plugin-local settings", async () => {
  root = await mkdtemp(join(tmpdir(), "network-routes-"));
  let route = "PROXY proxy.example:7890";
  const native = {
    status: async () => ({ platform: "win32", systemProxy: "" }),
    resolveProxy: vi.fn(async () => route),
    configure: async () => {},
    probe: async () => ({ status: 200 }),
  };
  const service = new NetworkPreferences(root, native);
  await service.initialize();
  expect(await service.resolve("https://example.com")).toBe(
    "http://proxy.example:7890",
  );
  await service.save({
    mode: "custom",
    url: "socks5://user:pass@proxy.example:1080",
  });
  route = "SOCKS5 proxy.example:1080";
  expect(await service.resolve("https://example.com")).toBe(
    "socks5://user:pass@proxy.example:1080",
  );
  route = "DIRECT";
  expect(await service.resolve("https://bypass.example.com")).toBe("");
  await service.save({ mode: "direct" });
  route = "PROXY ignored.example:8080";
  expect(await service.resolve("https://example.com")).toBe("");
  await service.save({ mode: "system" });
  route = "HTTPS pac.example:443; DIRECT";
  expect(await service.resolve("https://example.com")).toBe(
    "https://pac.example:443",
  );
});
it("serializes preference writes and resolves system mode without leaving a previous custom environment", async () => {
  root = await mkdtemp(join(tmpdir(), "network-prefs-"));
  const configure = vi.fn(async () => {}),
    native = {
      status: async () => ({ platform: "linux", systemProxy: "" }),
      configure,
      resolveProxy: async () => "DIRECT",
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
