import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdateService } from "../src/update-service";
import {
  APP_REPOSITORY,
  APP_UPDATE_FEED,
  compareAppVersions,
  parseAppRelease,
} from "../src/release";
import type { AppRelease } from "@yomni/contracts/updates";
const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0))
    await rm(path, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "yomni-app-updates-"));
  roots.push(directory);
  const bytes = Buffer.from("MZverified-installer-fixture");
  const release: AppRelease = {
    format: 1,
    repository: APP_REPOSITORY,
    channel: "stable",
    version: "0.1.1",
    publishedAt: "2026-10-13T00:00:00.000Z",
    notes: { zhCN: "## 修复\n- 下载进度" },
    capabilities: { "yomni.plugin.api": 1 },
    bundledPlugins: [],
    assets: [
      {
        platform: "win32-x64",
        filename: "Yomni-Setup-0.1.1-x64.exe",
        url: `https://github.com/${APP_REPOSITORY}/releases/download/v0.1.1/Yomni-Setup-0.1.1-x64.exe`,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ],
  };
  const request = vi.fn(
    async (input: RequestInfo | URL) =>
      new Response(
        String(input) === APP_UPDATE_FEED ? JSON.stringify(release) : bytes,
      ),
  );
  const install = vi.fn(async () => {});
  const service = new AppUpdateService({
    currentVersion: "0.1.0",
    directory,
    automatic: false,
    canInstall: true,
    request,
    install,
  });
  return { directory, bytes, release, request, install, service };
}
async function ready(service: AppUpdateService) {
  await service.check();
  await service.download();
  await expect.poll(() => service.snapshot().phase).toBe("ready");
}
describe("application updates", () => {
  it("recognizes the completed upgrade even while the old download metadata remains", async () => {
    const { directory, release, service } = await fixture();
    await writeFile(
      join(directory, "ready.json"),
      JSON.stringify({
        ...release,
        version: "0.1.0",
        assets: release.assets.map((asset) => ({
          ...asset,
          filename: asset.filename.replace("0.1.1", "0.1.0"),
          url: asset.url.replaceAll("0.1.1", "0.1.0"),
        })),
      }),
    );
    await service.initialize();
    expect(service.snapshot().installedUpdate).toBeUndefined();
    await writeFile(
      join(directory, "install-result.json"),
      '\uFEFF{"success":true,"version":"0.1.0"}',
    );
    await service.initialize();
    expect(service.snapshot()).toMatchObject({
      phase: "idle",
      installedUpdate: true,
    });
  });
  it("uses only current Yomni release metadata and rejects the former repository and installer", async () => {
    const { release } = await fixture();
    expect(APP_UPDATE_FEED).toContain("github.com/ezerror/yomni/");
    expect(parseAppRelease(release).repository).toBe("ezerror/yomni");
    const legacy = {
      ...release,
      repository: "ezerror/pal",
      assets: release.assets.map((asset) => ({
        ...asset,
        url: asset.url.replace("ezerror/yomni/", "ezerror/pal/"),
      })),
    };
    expect(() => parseAppRelease(legacy)).toThrow();
    expect(() =>
      parseAppRelease({ ...legacy, assets: release.assets }),
    ).toThrow();
    expect(() =>
      parseAppRelease({
        ...release,
        assets: release.assets.map((asset) => ({
          ...asset,
          filename: asset.filename.replace("Yomni-", "PAL-"),
          url: asset.url.replace("Yomni-", "PAL-"),
        })),
      }),
    ).toThrow();
  });
  it("checks numerically and rejects foreign, malformed and duplicate releases", async () => {
    const { release } = await fixture();
    expect(compareAppVersions("0.10.0", "0.2.0")).toBeGreaterThan(0);
    expect(() =>
      parseAppRelease({ ...release, repository: "someone/yomni" }),
    ).toThrow();
    expect(() =>
      parseAppRelease({ ...release, version: "0.1.1-beta" }),
    ).toThrow();
    expect(() =>
      parseAppRelease({
        ...release,
        assets: [
          { ...release.assets[0], url: "https://evil.example/setup.exe" },
        ],
      }),
    ).toThrow();
    expect(() =>
      parseAppRelease({
        ...release,
        assets: [release.assets[0], release.assets[0]],
      }),
    ).toThrow();
  });
  it("returns immediately from download, validates bytes, persists readiness and installs once", async () => {
    const { service, directory, bytes, request, install } = await fixture();
    const states: string[] = [];
    service.onChanged((s) => states.push(s.phase));
    await ready(service);
    expect(states).toContain("downloading");
    expect(states).toContain("verifying");
    const state = service.snapshot();
    expect(state.progress).toBe(100);
    expect(
      await readFile(
        join(
          directory,
          `${state.release!.assets[0]!.sha256}-${state.release!.assets[0]!.filename}`,
        ),
      ),
    ).toEqual(bytes);
    const restored = new AppUpdateService({
      currentVersion: "0.1.0",
      directory,
      automatic: false,
      canInstall: true,
      request,
      install,
    });
    await restored.initialize();
    expect(restored.snapshot().phase).toBe("ready");
    await Promise.all([restored.install(), restored.install()]);
    expect(install).toHaveBeenCalledTimes(1);
  });
  it("retains availability after a corrupt or interrupted download and never installs it", async () => {
    const { service, request, bytes, directory, install } = await fixture();
    request.mockImplementation(
      async (input) =>
        new Response(
          String(input) === APP_UPDATE_FEED
            ? JSON.stringify((await fixture()).release)
            : Buffer.alloc(bytes.length, 0),
        ),
    );
    await service.check();
    await service.download();
    await expect.poll(() => service.snapshot().phase).toBe("error");
    expect(service.snapshot().error).toContain("checksum");
    await expect(service.install()).rejects.toThrow("Download");
    expect(install).not.toHaveBeenCalled();
    await expect(readFile(join(directory, "ready.json"))).rejects.toThrow();
  });
  it("rejects redirects to non-GitHub endpoints", async () => {
    const { service, request } = await fixture();
    request.mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.org/update.json" },
        }),
    );
    const state = await service.check();
    expect(state.phase).toBe("error");
    expect(state.error).toContain("Untrusted");
  });
  it("leaves quiet background errors unobtrusive and allows manual retry", async () => {
    const { service, request, release } = await fixture();
    request.mockImplementation(
      async () => new Response("unavailable", { status: 503 }),
    );
    expect((await service.check(true)).phase).toBe("idle");
    expect((await service.check()).error).toContain("503");
    request.mockImplementation(
      async () => new Response(JSON.stringify(release)),
    );
    expect((await service.check()).phase).toBe("available");
  });
  it("blocks running tasks, changed releases and local tampering before restart", async () => {
    const { directory, release, request, install } = await fixture();
    const busy = vi.fn(async () => true);
    const service = new AppUpdateService({
      currentVersion: "0.1.0",
      directory,
      automatic: false,
      canInstall: true,
      request,
      install,
      busy,
    });
    await ready(service);
    await expect(service.install()).rejects.toThrow("Tasks");
    expect(install).not.toHaveBeenCalled();
    busy.mockResolvedValue(false);
    request.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            ...release,
            assets: [{ ...release.assets[0], sha256: "a".repeat(64) }],
          }),
        ),
    );
    await expect(service.install()).rejects.toThrow("no longer");
    request.mockImplementation(
      async () => new Response(JSON.stringify(release)),
    );
    await writeFile(
      join(
        directory,
        `${release.assets[0]!.sha256}-${release.assets[0]!.filename}`,
      ),
      "tampered",
    );
    await expect(service.install()).rejects.toThrow("size mismatch");
    expect(install).not.toHaveBeenCalled();
  });
  it("blocks incompatible installed plugins before installing", async () => {
    const { directory, request, install } = await fixture();
    const service = new AppUpdateService({
      currentVersion: "0.1.0",
      directory,
      automatic: false,
      canInstall: true,
      request,
      install,
      warnings: async () => ["yomni.example: extension.new"],
    });
    await ready(service);
    await expect(service.install()).rejects.toThrow("incompatible");
    expect(install).not.toHaveBeenCalled();
  });
  it("offers no restart installation in a portable or development copy", async () => {
    const { directory, request } = await fixture();
    const service = new AppUpdateService({
      currentVersion: "0.1.0",
      directory,
      automatic: false,
      canInstall: false,
      request,
    });
    await ready(service);
    await expect(service.install()).rejects.toThrow("installed Windows");
  });
});

it("treats an empty public release feed as no update, without an error", async () => {
  const { service, request } = await fixture();
  request.mockImplementation(
    async () => new Response("not found", { status: 404 }),
  );
  const state = await service.check();
  expect(state.phase).toBe("current");
  expect(state.error).toBeUndefined();
});
it("keeps the interface responsive and cancels a streamed download", async () => {
  const { directory, release, bytes, install } = await fixture();
  let sent = false;
  const request: typeof fetch = async (input, init) => {
    if (String(input) === APP_UPDATE_FEED)
      return new Response(JSON.stringify(release));
    const signal = init?.signal;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 8));
          sent = true;
          signal?.addEventListener(
            "abort",
            () => controller.error(new Error("cancelled")),
            { once: true },
          );
        },
      }),
    );
  };
  const service = new AppUpdateService({
    currentVersion: "0.1.0",
    directory,
    automatic: false,
    canInstall: true,
    request,
    install,
  });
  await service.check();
  await service.download();
  await expect.poll(() => sent).toBe(true);
  expect(service.snapshot().phase).toBe("downloading");
  expect(service.snapshot().received).toBe(8);
  service.cancel();
  await expect.poll(() => service.snapshot().phase).toBe("available");
  expect(install).not.toHaveBeenCalled();
});
