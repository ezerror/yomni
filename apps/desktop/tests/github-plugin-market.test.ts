import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import {
  GithubPluginCatalog,
  githubRepository,
} from "../src/main/plugins/packages/github-catalog";
import { PluginMarket } from "../src/main/plugins/plugin-market";
import { PluginService } from "../src/main/plugins/plugin-service";
import { resolveInstallPlan } from "../src/main/plugins/plugin-install-plan";
import { npmFixture } from "./fixtures/npm-market";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function temporary() {
  const root = await mkdtemp(join(tmpdir(), "yomni-github-market-"));
  cleanup.push(async () => {
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe fixture cleanup");
    await rm(root, { recursive: true, force: true });
  });
  return root;
}
function githubFixture() {
  let plugin = npmFixture("example.github");
  let corrupt = false;
  let apiStatus = 200;
  const requests: string[] = [];
  const repository = "publisher/example-plugin";
  const base = () =>
    `https://github.com/${repository}/releases/download/v${plugin.pkg.version}/`;
  const metadata = () => ({
    format: 1,
    package: plugin.pkg,
    declaration: JSON.parse(
      JSON.stringify({
        ...plugin.manifest,
        title: plugin.manifest.name,
        id: undefined,
        apiVersion: undefined,
        name: undefined,
        version: undefined,
        main: undefined,
      }),
    ),
    asset: {
      name: "plugin.tgz",
      sha256: plugin.sha256,
      integrity: plugin.metadata.dist.integrity,
      bytes: plugin.bytes.length,
      platforms: ["any"],
    },
  });
  const request = (async (input) => {
    const url = String(input);
    requests.push(url);
    if (url === `https://api.github.com/repos/${repository}/releases/latest`) {
      if (apiStatus !== 200)
        return new Response("Rate limited", {
          status: apiStatus,
          headers: {
            "x-ratelimit-reset": String(Math.ceil(Date.now() / 1000) + 300),
          },
        });
      return Response.json({
        tag_name: `v${plugin.pkg.version}`,
        draft: false,
        prerelease: false,
        body: "Release notes",
        assets: [
          {
            name: "plugin-release.json",
            browser_download_url: base() + "plugin-release.json",
          },
          {
            name: "plugin.tgz",
            browser_download_url: base() + "plugin.tgz",
            size: plugin.bytes.length,
          },
        ],
      });
    }
    if (
      url ===
      `https://github.com/${repository}/releases/latest/download/plugin-release.json`
    )
      return new Response(null, {
        status: 302,
        headers: { location: base() + "plugin-release.json" },
      });
    if (url === base() + "plugin-release.json")
      return Response.json(metadata());
    if (url === base() + "plugin.tgz")
      return new Response(null, {
        status: 302,
        headers: {
          location:
            "https://release-assets.githubusercontent.com/plugin.tgz?signature=example",
        },
      });
    if (
      url.startsWith("https://release-assets.githubusercontent.com/plugin.tgz")
    )
      return new Response(
        new Uint8Array(corrupt ? Buffer.from("altered archive") : plugin.bytes),
      );
    return new Response("Missing", { status: 404 });
  }) as typeof fetch;
  return {
    repository,
    requests,
    request,
    metadata,
    rateLimit(status: number) {
      apiStatus = status;
    },
    get plugin() {
      return plugin;
    },
    update() {
      plugin = npmFixture("example.github", { version: "2.0.0" });
    },
    corrupt() {
      corrupt = true;
    },
  };
}

it.each([403, 429])(
  "discovers and pins the static release when the API returns %s, backs off and still verifies archive integrity",
  async (status) => {
    const f = githubFixture();
    f.rateLimit(status);
    const catalog = new GithubPluginCatalog(await temporary(), f.request);
    const signal = new AbortController().signal;
    const entry = await catalog.resolve(
      f.repository,
      "https://registry.npmjs.org/",
      signal,
    );
    expect(entry.github?.tag).toBe("v1.0.0");
    expect(entry.url).toBe(
      `https://github.com/${f.repository}/releases/download/v1.0.0/plugin.tgz`,
    );
    expect(entry.sha256).toBe(f.plugin.sha256);
    f.update();
    const updated = await catalog.resolve(
      f.repository,
      "https://registry.npmjs.org/",
      signal,
    );
    expect(updated.github?.tag).toBe("v2.0.0");
    expect(
      f.requests.filter((url) => url.includes("api.github.com")),
    ).toHaveLength(1);
    f.corrupt();
    await expect(catalog.archive(updated, signal)).rejects.toThrow(
      "integrity mismatch",
    );
  },
);

it("does not accept a different repository's release as the fallback metadata source", async () => {
  const f = githubFixture();
  f.rateLimit(403);
  const request = (async (input, init) => {
    const url = String(input);
    if (url.includes("/releases/latest/download/"))
      return new Response(null, {
        status: 302,
        headers: {
          location:
            "https://github.com/another/plugin/releases/download/v1.0.0/plugin-release.json",
        },
      });
    if (url.includes("/another/plugin/")) return Response.json(f.metadata());
    return f.request(input, init);
  }) as typeof fetch;
  const catalog = new GithubPluginCatalog(await temporary(), request);
  await expect(
    catalog.resolve(
      f.repository,
      "https://registry.npmjs.org/",
      new AbortController().signal,
    ),
  ).rejects.toThrow("this repository's release");
});

it("discovers GitHub release metadata without downloading the plugin, then verifies redirected archive bytes", async () => {
  const root = await temporary(),
    f = githubFixture();
  const catalog = new GithubPluginCatalog(root, f.request);
  const entry = await catalog.resolve(
    "https://github.com/" + f.repository,
    "https://registry.npmjs.org/",
    new AbortController().signal,
  );
  expect(entry.github).toEqual({
    repository: f.repository,
    tag: "v1.0.0",
    asset: "plugin.tgz",
  });
  expect(f.requests).toHaveLength(2);
  const file = await catalog.archive(entry, new AbortController().signal);
  expect(
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex"),
  ).toBe(entry.sha256);
  const count = f.requests.length;
  await catalog.archive(entry, new AbortController().signal);
  expect(f.requests).toHaveLength(count);
  await writeFile(file, "tampered cache");
  await expect(
    catalog.archive(entry, new AbortController().signal),
  ).rejects.toThrow("integrity mismatch");
  expect(() =>
    githubRepository("https://github.com/publisher/plugin/tree/main"),
  ).toThrow();
});

it("rejects a changed GitHub download without caching or installing it", async () => {
  const f = githubFixture(),
    catalog = new GithubPluginCatalog(await temporary(), f.request);
  const entry = await catalog.resolve(
    f.repository,
    "https://registry.npmjs.org/",
    new AbortController().signal,
  );
  f.corrupt();
  await expect(
    catalog.archive(entry, new AbortController().signal),
  ).rejects.toThrow("integrity mismatch");
});

it("adds new default GitHub sources to an existing npm-only configuration while preserving preferences", async () => {
  const root = await temporary(),
    f = githubFixture();
  await mkdir(join(root, "market"));
  const stored = {
    registry: "https://registry.npmjs.org/",
    packages: [],
    autoUpdate: false,
  };
  await writeFile(join(root, "market/source.json"), JSON.stringify(stored));
  const defaults = join(root, "defaults.json");
  await writeFile(
    defaults,
    JSON.stringify({ ...stored, repositories: [f.repository] }),
  );
  const plugins = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
  );
  await plugins.initialize();
  cleanup.push(() => plugins.close());
  const market = new PluginMarket(join(root, "market"), plugins, "0.1.2", {
    defaults,
    request: f.request,
  });
  await market.initialize();
  cleanup.push(async () => market.stop());
  expect((await market.snapshot()).source).toMatchObject({
    ...stored,
    repositories: [f.repository],
  });
  expect(
    JSON.parse(await readFile(join(root, "market/source.json"), "utf8")),
  ).toEqual(stored);
});

it("does not replace an installed GitHub plugin with another repository's package of the same identity", async () => {
  const f = githubFixture(),
    catalog = new GithubPluginCatalog(await temporary(), f.request);
  const entry = await catalog.resolve(
    f.repository,
    "https://registry.npmjs.org/",
    new AbortController().signal,
  );
  expect(() =>
    resolveInstallPlan(
      entry,
      [entry],
      [
        {
          manifest: entry.manifest,
          packageName: entry.packageName,
          registry: entry.registry,
          digest: "a".repeat(64),
          source: "github",
          repository: "another/publisher",
          active: false,
          granted: true,
          bundled: false,
        },
      ],
      () => true,
    ),
  ).toThrow("publisher changed");
});

it("loads default GitHub sources on first read, installs, persists its origin, updates and restores after restart", async () => {
  const root = await temporary(),
    f = githubFixture();
  const defaults = join(root, "market-source.json");
  await writeFile(
    defaults,
    JSON.stringify({
      registry: "https://registry.npmjs.org/",
      packages: [],
      repositories: [f.repository],
      autoUpdate: true,
    }),
  );
  let plugins = new PluginService(
    join(root, "prefs.json"),
    join(root, "storage"),
  );
  await plugins.initialize();
  cleanup.push(() => plugins.close());
  const market = new PluginMarket(join(root, "market"), plugins, "0.1.2", {
    defaults,
    request: f.request,
  });
  cleanup.push(async () => market.stop());
  await market.initialize();
  const first = await market.snapshot();
  expect(first.entries).toHaveLength(1);
  expect(first.error).toBeUndefined();
  await market.confirmInstall(
    (
      await market.planInstall(
        first.entries[0]!.manifest.id,
        first.entries[0]!.sha256,
      )
    ).token,
  );
  expect(plugins.packageCandidates()[0]).toMatchObject({
    source: "github",
    repository: f.repository,
  });
  await plugins.setEnabled("example.github", true);
  f.update();
  await market.checkUpdates();
  expect((await market.snapshot()).pendingUpdates).toContainEqual({
    id: "example.github",
    version: "2.0.0",
  });
  await market.applyPending();
  expect(plugins.packageCandidates()[0]!.manifest.version).toBe("2.0.0");
  market.stop();
  await plugins.close();
  plugins = new PluginService(join(root, "prefs.json"), join(root, "storage"));
  await plugins.initialize();
  expect(plugins.packageCandidates()[0]).toMatchObject({
    source: "github",
    repository: f.repository,
    manifest: { version: "2.0.0" },
  });
}, 120_000);
