import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { ToolRegistry } from "@modera/agent-host";
import {
  hostCompatibilityIssues,
  samePluginApproval,
  type PluginManifest,
} from "@modera/contracts";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { PluginMarket } from "../apps/desktop/src/main/plugins/plugin-market";
import {
  githubReleaseEntries,
  githubAssetDownload,
  repositoryName,
} from "../apps/desktop/src/main/plugins/github-plugin-source";
import { digest } from "../apps/desktop/src/main/plugins/plugin-package";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
function fixture(version = "1.0.0", extra: Partial<PluginManifest> = {}) {
  const manifest: PluginManifest = {
    declarations: {},
    id: "modera.fixture",
    name: "Fixture",
    version,
    apiVersion: 1,
    main: "dist/index.cjs",
    permissions: [],
    config: {
      greeting: { type: "string", title: "Greeting", default: "hello" },
    },
    ...extra,
  };
  const compatibility = {
    minHostVersion: "0.1.0",
    maxHostVersion: "999999.0.0",
    platforms: ["any"],
  };
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
    "dist/index.cjs": Buffer.from("exports.activate=async()=>({});").toString(
      "base64",
    ),
  };
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }));
  const url = `https://github.com/modera-ai/plugin-fixture/releases/download/v${version}/fixture.moderax`;
  return { manifest, compatibility, files, bytes, url };
}
async function setup(bundled = false) {
  const root = await mkdtemp(join(tmpdir(), "modera-github-update-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const shipped = join(root, "shipped/fixture");
  const config = join(root, "defaults.yml");
  if (bundled) {
    await mkdir(join(shipped, "dist"), { recursive: true });
    const original = fixture();
    await writeFile(
      join(shipped, "plugin.json"),
      JSON.stringify(original.manifest),
    );
    await writeFile(
      join(shipped, "dist/index.cjs"),
      "exports.activate=async()=>({});",
    );
    await writeFile(
      config,
      "version: 1\nprofiles:\n  default:\n    plugins:\n      modera.fixture: { enabled: true }\n",
    );
  }
  const serviceOptions = bundled
    ? {
        pluginDirectories: [join(root, "shipped")],
        trustedBundled: { "modera.fixture": shipped },
        defaultComposition: config,
      }
    : {};
  let current = fixture();
  let repository = "modera-ai/plugin-fixture";
  let badChecksum = false;
  let offline = false;
  const request = (async (input: string | URL | Request) => {
    const url = String(input);
    if (offline) return new Response("offline", { status: 503 });
    if (url.includes("/search/")) return Response.json({ items: [] });
    if (url.endsWith("/releases/latest"))
      return Response.json({
        tag_name: `v${current.manifest.version}`,
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "plugin-release.json",
            size: 1000,
            url: "https://api.github.com/repos/modera-ai/plugin-fixture/releases/assets/1",
            browser_download_url: `https://github.com/modera-ai/plugin-fixture/releases/download/v${current.manifest.version}/plugin-release.json`,
          },
          {
            name: "fixture.moderax",
            size: current.bytes.length,
            url: "https://api.github.com/repos/modera-ai/plugin-fixture/releases/assets/2",
            browser_download_url: current.url,
          },
        ],
      });
    if (url.endsWith("/assets/1"))
      return Response.json({
        format: 1,
        repository,
        tag: `v${current.manifest.version}`,
        entries: [
          {
            manifest: current.manifest,
            url: current.url,
            sha256: badChecksum ? "0".repeat(64) : digest(current.bytes),
            bytes: current.bytes.length,
            ...current.compatibility,
            notes: "release",
          },
        ],
      });
    if (url.endsWith("/assets/2"))
      return new Response(new Uint8Array(current.bytes));
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
  const make = () => {
    const service = new PluginService(
      join(root, "plugins.json"),
      join(root, "storage"),
      new ToolRegistry(),
      [],
      serviceOptions,
    );
    const market = new PluginMarket(
      join(root, "market"),
      service,
      "0.1.0",
      false,
      undefined,
      request,
      0,
    );
    cleanup.push(() => service.close());
    return { service, market };
  };
  const first = make();
  await first.market.initialize();
  await first.market.configure({
    mode: "github",
    repositories: [repository],
    autoUpdate: true,
  });
  await first.service.initialize();
  return {
    ...first,
    root,
    make,
    request,
    set: (value: ReturnType<typeof fixture>) => {
      current = value;
    },
    spoof: () => {
      repository = "attacker/plugin-fixture";
    },
    corrupt: () => {
      badChecksum = true;
    },
    offline: () => {
      offline = true;
    },
  };
}
it("uses capability contracts rather than plugin release versions", () => {
  expect(
    hostCompatibilityIssues(
      fixture("50.0.0", { requiresHost: { "pal.extension.ui.panel": 1 } })
        .manifest,
    ),
  ).toEqual([]);
  expect(
    hostCompatibilityIssues(
      fixture("1.0.0", { requiresHost: { "extension.future": 1 } }).manifest,
    ),
  ).toHaveLength(1);
  expect(
    hostCompatibilityIssues(
      fixture("1.0.0", { requiresHost: { "pal.extension.ui.panel": 2 } })
        .manifest,
    ),
  ).toHaveLength(1);
  expect(
    samePluginApproval(
      fixture().manifest,
      fixture("2.0.0", { permissions: ["pal.process.spawn"] }).manifest,
    ),
  ).toBe(false);
});
it("loads release metadata and rejects a forged repository identity", async () => {
  const f = await setup();
  expect(
    repositoryName("https://github.com/Modera-AI/plugin-fixture.git"),
  ).toBe("modera-ai/plugin-fixture");
  expect(
    await githubReleaseEntries("modera-ai/plugin-fixture", f.request),
  ).toHaveLength(1);
  f.spoof();
  await expect(
    githubReleaseEntries("modera-ai/plugin-fixture", f.request),
  ).rejects.toThrow("repository or tag mismatch");
});
it("installs inert packages, stages updates and applies them before activation after restart", async () => {
  const f = await setup();
  const catalog = await f.market.snapshot(true);
  await f.market.install("modera.fixture", catalog.entries[0]!.sha256);
  expect(f.service.list("p").plugins[0]!.granted).toBe(false);
  f.set(fixture("2.0.0"));
  await f.market.checkUpdates();
  expect(f.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  expect((await f.market.snapshot()).pendingUpdates).toEqual([
    { id: "modera.fixture", version: "2.0.0" },
  ]);
  await f.service.close();
  const next = f.make();
  await next.market.initialize();
  await next.service.initialize(() => next.market.applyPending());
  expect(next.service.list("p").plugins[0]!.manifest.version).toBe("2.0.0");
  expect(next.service.list("p").plugins[0]!.granted).toBe(false);
});
it("updates active bundled plugins on restart, preserves settings and restores the builtin on removal", async () => {
  const f = await setup(true);
  expect(f.service.list("p").plugins[0]!.state).toBe("active");
  const initial = await f.service.config.read("modera.fixture", null);
  await f.service.updateConfig({
    id: "modera.fixture",
    projectId: null,
    revision: initial.revision,
    overrides: { greeting: "retained" },
  });
  f.set(fixture("2.0.0"));
  await f.market.checkUpdates();
  await f.service.close();
  const next = f.make();
  await next.market.initialize();
  await next.service.initialize(() => next.market.applyPending());
  const item = next.service.list("p").plugins[0]!;
  expect(item.manifest.version).toBe("2.0.0");
  expect(item.origin).toBe("installed");
  expect(item.state).toBe("active");
  expect(
    (await next.service.config.read("modera.fixture", null)).values.greeting,
  ).toBe("retained");
  await next.service.uninstall("modera.fixture");
  expect(next.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  expect(next.service.list("p").plugins[0]!.origin).toBe("bundled");
  expect(
    (await next.service.config.read("modera.fixture", null)).values.greeting,
  ).toBe("retained");
});
it("skips permission increases and unsupported capabilities, and retains the old version on corrupt downloads", async () => {
  const f = await setup(true);
  f.set(fixture("2.0.0", { permissions: ["pal.process.spawn"] }));
  await f.market.checkUpdates();
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
  f.set(fixture("2.0.0", { requiresHost: { "extension.future": 1 } }));
  const catalog = await f.market.snapshot(true);
  await expect(
    f.market.install("modera.fixture", catalog.entries[0]!.sha256),
  ).rejects.toThrow("capability");
  f.set(fixture("2.0.0"));
  f.corrupt();
  await f.market.checkUpdates();
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
  expect(f.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  f.offline();
  await f.market.checkUpdates();
  expect(f.service.list("p").plugins[0]!.state).toBe("active");
});
it("rejects modified staged files without losing the builtin", async () => {
  const f = await setup(true);
  f.set(fixture("2.0.0"));
  await f.market.checkUpdates();
  const queue = JSON.parse(
    await readFile(join(f.root, "market/pending.json"), "utf8"),
  );
  await writeFile(
    join(queue[0].folder, "dist/index.cjs"),
    "throw Error('tampered');",
  );
  await f.service.close();
  const next = f.make();
  await next.market.initialize();
  await next.service.initialize(() => next.market.applyPending());
  expect(next.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  expect(next.service.list("p").plugins[0]!.state).toBe("active");
});

it("stages a manual update of an active builtin even when automatic updates are disabled", async () => {
  const f = await setup(true);
  await f.market.configure({
    ...(await f.market.snapshot()).source,
    autoUpdate: false,
  });
  f.set(fixture("2.0.0"));
  const catalog = await f.market.snapshot(true);
  await f.market.install("modera.fixture", catalog.entries[0]!.sha256);
  expect(f.service.list("p").plugins[0]!.state).toBe("active");
  expect(f.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  await f.service.close();
  const next = f.make();
  await next.market.initialize();
  await next.service.initialize(() => next.market.applyPending());
  expect(next.service.list("p").plugins[0]!.manifest.version).toBe("2.0.0");
  expect(next.service.list("p").plugins[0]!.state).toBe("active");
  await next.service.close();
  const third = f.make();
  await third.market.initialize();
  await third.service.initialize(() => third.market.applyPending());
  expect(third.service.list("p").plugins[0]!.manifest.version).toBe("2.0.0");
  expect(third.service.list("p").plugins[0]!.state).toBe("active");
});
it("refuses a release which changed after the user selected it", async () => {
  const f = await setup();
  const catalog = await f.market.snapshot(true);
  f.set(fixture("2.0.0"));
  await expect(
    f.market.install("modera.fixture", catalog.entries[0]!.sha256),
  ).rejects.toThrow("withdrawn or changed");
  expect(f.service.list("p").plugins).toHaveLength(0);
});

it("downloads public assets without an API request and validates their repository", async () => {
  const calls: string[] = [];
  const request = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response("public");
  }) as typeof fetch;
  const url =
    "https://github.com/modera-ai/plugin-fixture/releases/download/v1.0.0/plugin-release.json";
  const api =
    "https://api.github.com/repos/modera-ai/plugin-fixture/releases/assets/1";
  expect((await githubAssetDownload(url, api, 100, request)).toString()).toBe(
    "public",
  );
  expect(calls).toEqual([url]);
  await expect(
    githubAssetDownload(
      url.replace("plugin-fixture", "plugin-forged"),
      api,
      100,
      request,
    ),
  ).rejects.toThrow("Invalid GitHub release asset address");
  expect(calls).toHaveLength(1);
});

it("discovers public stable latest releases without REST API quota and rejects foreign assets", async () => {
  const plugin = fixture("1.0.0");
  const calls: string[] = [];
  let assetUrl = plugin.url;
  const request = (async (input: string | URL | Request) => {
    calls.push(String(input));
    if (String(input).includes("api.github.com"))
      throw new Error("REST API must not be used");
    return Response.json({
      format: 1,
      repository: "modera-ai/plugin-fixture",
      tag: "v1.0.0",
      entries: [
        {
          manifest: plugin.manifest,
          sha256: digest(plugin.bytes),
          bytes: plugin.bytes.length,
          url: assetUrl,
          minHostVersion: "0.1.0",
          maxHostVersion: "1.0.0",
          platforms: ["any"],
          notes: "public",
        },
      ],
    });
  }) as typeof fetch;
  const entries = await githubReleaseEntries(
    "modera-ai/plugin-fixture",
    request,
    "v1.0.0",
  );
  expect(entries).toHaveLength(1);
  expect(entries[0]!.assetApiUrl).toBeUndefined();
  expect(calls).toEqual([
    "https://github.com/modera-ai/plugin-fixture/releases/latest/download/plugin-release.json",
  ]);
  assetUrl =
    "https://github.com/impostor/fixture/releases/download/v1.0.0/fixture.moderax";
  await expect(
    githubReleaseEntries("modera-ai/plugin-fixture", request),
  ).rejects.toThrow("asset of the selected release");
});

it("resolves the renamed official filesystem repository before release validation", async () => {
  expect(
    repositoryName("https://github.com/Modera-AI/plugin-workspace.git"),
  ).toBe("modera-ai/plugin-filesystem");
  const { manifest, compatibility, bytes } = fixture("0.4.1", {
    id: "modera.filesystem",
  });
  const repository = "modera-ai/plugin-filesystem";
  const url = `https://github.com/${repository}/releases/download/v0.4.1/filesystem.moderax`;
  const entries = await githubReleaseEntries(
    "modera-ai/plugin-workspace",
    (async (input) => {
      expect(String(input)).toBe(
        `https://github.com/${repository}/releases/latest/download/plugin-release.json`,
      );
      return new Response(
        JSON.stringify({
          format: 1,
          repository,
          tag: "v0.4.1",
          entries: [
            {
              manifest,
              ...compatibility,
              url,
              sha256: digest(bytes),
              bytes: bytes.length,
              notes: "",
            },
          ],
        }),
      );
    }) as typeof fetch,
  );
  expect(entries[0]?.repository).toBe(repository);
  expect(entries[0]?.manifest.id).toBe("modera.filesystem");
});
