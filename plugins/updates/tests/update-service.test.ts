import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdateService } from "../src/update-service";
import {
  APP_REPOSITORY,
  APP_UPDATE_FEED,
  CNB_UPDATE_FEED,
  CNB_RELEASES,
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
    async (input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(
        [APP_UPDATE_FEED, CNB_UPDATE_FEED].includes(String(input))
          ? JSON.stringify(release)
          : bytes,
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
          [APP_UPDATE_FEED, CNB_UPDATE_FEED].includes(String(input))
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
  it("rejects redirects to untrusted endpoints", async () => {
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
    if ([APP_UPDATE_FEED, CNB_UPDATE_FEED].includes(String(input)))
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

it("checks, downloads and revalidates through the public mirror when GitHub is blocked", async () => {
  const { service, request, release, bytes, install } = await fixture();
  const url = CNB_RELEASES + "/download/v0.1.1/" + release.assets[0]!.filename;
  request.mockImplementation(async (input) => {
    if (input === CNB_UPDATE_FEED) return Response.json(release);
    if (input === url)
      return Response.redirect("https://asset.cnb.cool/installer");
    if (input === "https://asset.cnb.cool/installer")
      return new Response(bytes);
    throw new Error("GitHub blocked");
  });
  await ready(service);
  await service.install();
  expect(install).toHaveBeenCalledOnce();
  expect(
    request.mock.calls.filter(([url]) => url === CNB_UPDATE_FEED),
  ).toHaveLength(3);
});

it("uses the newer version and refuses conflicting installer identities", async () => {
  const { service, request, release } = await fixture();
  const newer = JSON.parse(
    JSON.stringify(release).replaceAll("0.1.1", "0.1.10"),
  );
  request.mockImplementation(async (input) =>
    Response.json(input === CNB_UPDATE_FEED ? newer : release),
  );
  expect((await service.check()).release?.version).toBe("0.1.10");
  request.mockImplementation(async (input) =>
    Response.json(
      input === CNB_UPDATE_FEED
        ? {
            ...release,
            assets: [{ ...release.assets[0], sha256: "0".repeat(64) }],
          }
        : release,
    ),
  );
  expect((await service.check()).error).toMatch(/disagree/);
});

it("does not wait for a hung source or treat a single 404 as two empty feeds", async () => {
  const { service, request, release } = await fixture();
  request.mockImplementation(
    async (input) =>
      new Response(null, { status: input === APP_UPDATE_FEED ? 404 : 503 }),
  );
  expect((await service.check()).error).toMatch(/503/);
  let stopped = false;
  request.mockImplementation(async (input, init) =>
    input === CNB_UPDATE_FEED
      ? Response.json(release)
      : new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            stopped = true;
            reject(new Error("stopped"));
          });
        }),
  );
  expect((await service.check()).phase).toBe("available");
  expect(stopped).toBe(true);
});

it.each(["resume", "restart", "repair", "invalid range", "416"])(
  "switches sources after a truncated body and handles %s",
  async (mode) => {
    const { service, request, release, bytes } = await fixture();
    const attempts: string[] = [];
    request.mockImplementation(async (input, init) => {
      if (input === APP_UPDATE_FEED) return Response.json(release);
      if (input === CNB_UPDATE_FEED) throw Error("unavailable");
      const range = new Headers(init?.headers).get("range");
      attempts.push(new URL(String(input)).hostname + " " + range);
      if (input === release.assets[0]!.url)
        return new Response(
          mode === "repair" ? Buffer.alloc(8) : bytes.subarray(0, 8),
        );
      if (String(input).startsWith(CNB_RELEASES))
        return Response.redirect("https://asset.cnb.cool/setup");
      if (range && mode === "416") return new Response(null, { status: 416 });
      if (range && mode === "invalid range")
        return new Response(bytes.subarray(1), {
          status: 206,
          headers: {
            "Content-Range": `bytes 1-${bytes.length - 1}/${bytes.length}`,
          },
        });
      if (mode === "restart" || !range) return new Response(bytes);
      return new Response(bytes.subarray(8), {
        status: 206,
        headers: {
          "Content-Range": `bytes 8-${bytes.length - 1}/${bytes.length}`,
        },
      });
    });
    await ready(service);
    expect(attempts.slice(0, 3)).toEqual([
      "github.com null",
      "cnb.cool bytes=8-",
      "asset.cnb.cool bytes=8-",
    ]);
    if (mode === "repair") expect(attempts.at(-1)).toBe("asset.cnb.cool null");
  },
);

it("resumes from the saved file size across cancellation and process restart", async () => {
  const { service, request, release, directory, bytes } = await fixture();
  request.mockImplementation(async (input, init) => {
    if (input === APP_UPDATE_FEED || input === CNB_UPDATE_FEED)
      return Response.json(release);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 8));
          init?.signal?.addEventListener("abort", () =>
            controller.error(new Error("cancelled")),
          );
        },
      }),
    );
  });
  service.onChanged((s) => {
    if (s.received === 8) service.cancel();
  });
  await service.check();
  await service.download();
  await service.settled();
  expect(service.snapshot().phase).toBe("available");
  const next = new AppUpdateService({
    directory,
    currentVersion: "0.1.0",
    automatic: false,
    canInstall: false,
    request,
  });
  request.mockImplementation(async (input, init) => {
    if (input === APP_UPDATE_FEED || input === CNB_UPDATE_FEED)
      return Response.json(release);
    expect(new Headers(init?.headers).get("range")).toBe("bytes=8-");
    return new Response(bytes.subarray(8), {
      status: 206,
      headers: {
        "Content-Range": `bytes 8-${bytes.length - 1}/${bytes.length}`,
      },
    });
  });
  await next.initialize();
  expect(next.snapshot().phase).toBe("idle");
  await ready(next);
});
