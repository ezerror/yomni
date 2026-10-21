import { writePluginPackage } from "./fixtures/plugin-package";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { startDevelopmentBridge } from "../apps/desktop/src/main/plugins/development-bridge";
import type { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";

it("requires the local token, rejects browser origins, confirms permission changes and detaches", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-dev-bridge-"));
  const deployDevelopment = vi.fn(),
    detachDevelopment = vi.fn(),
    confirm = vi.fn(async () => true),
    reload = vi.fn();
  const close = await startDevelopmentBridge({
    directory: root,
    plugins: {
      deployDevelopment,
      detachDevelopment,
      list: () => ({ plugins: [] }),
    } as unknown as PluginService,
    confirm,
    reload,
  });
  try {
    const descriptor = JSON.parse(
      await readFile(join(root, "session.json"), "utf8"),
    );
    const plugin = join(root, "plugin");
    await mkdir(plugin);
    const manifest = {
      apiVersion: 1,
      id: "example.dev",
      name: "Dev",
      version: "1.0.0",
      main: "index.cjs",
      permissions: [] as string[],
    };
    await writePluginPackage(plugin, manifest);
    await writeFile(
      join(plugin, "index.cjs"),
      "exports.activate = () => ({});",
    );
    const call = (route: string, extra = {}) =>
      fetch(descriptor.url + route, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${descriptor.token}`,
          "Content-Type": "application/json",
          ...extra,
        },
        body: JSON.stringify({ clientId: "test", directories: [plugin] }),
      });
    expect((await fetch(descriptor.url + "/status")).status).toBe(403);
    expect((await call("/deploy", { Origin: "http://localhost" })).status).toBe(
      403,
    );
    expect(deployDevelopment).not.toHaveBeenCalled();
    expect((await call("/deploy")).status).toBe(200);
    expect((await call("/deploy")).status).toBe(200);
    expect(confirm).toHaveBeenCalledTimes(1);
    manifest.permissions = ["pal.storage.read"];
    await writePluginPackage(plugin, manifest);
    expect((await call("/deploy")).status).toBe(200);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledWith(["example.dev"]);
    expect((await call("/detach")).status).toBe(200);
    expect(detachDevelopment).toHaveBeenCalledWith("test");
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
});
