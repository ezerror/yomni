import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { ToolRegistry } from "@modera/agent-host";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { PluginMarket } from "../apps/desktop/src/main/plugins/plugin-market";
import {
  decodePackage,
  digest,
  safePackagePath,
} from "../apps/desktop/src/main/plugins/plugin-package";
import { localPluginSource } from "../apps/desktop/src/main/plugins/local-plugin-source";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const compatibility = {
  minHostVersion: "0.1.0",
  maxHostVersion: "0.2.0",
  platforms: ["any"],
};
function pack(version = "1.0.0", extra: Record<string, string> = {}) {
  const manifest = {
    declarations: {},
    apiVersion: 1,
    id: "example.market",
    name: "Market fixture",
    version,
    main: "dist/index.cjs",
    permissions: [],
    config: {
      greeting: { type: "string", default: "hello", title: "Greeting" },
    },
  };
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
    "dist/index.cjs": Buffer.from("exports.activate=async()=>({});").toString(
      "base64",
    ),
    "dist/icon.png": Buffer.from([0, 255, 130, 3]).toString("base64"),
    ...extra,
  };
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }));
  return { bytes, manifest, files };
}
it.each([
  [{ permissions: ["desktop.future"] }, "desktop.future"],
  [{ apiVersion: 99 }, "apiVersion"],
  [{ extensions: ["future.surface"] }, "future.surface"],
  [{ requiresHost: { "context.future": 1 } }, "context.future"],
  [{ requiresHost: { "plugin.api": 99 } }, "plugin.api@99"],
])(
  "explains unsupported plugin contracts before installation: %j",
  (patch, detail) => {
    const { manifest } = pack();
    const bytes = pack("1.0.0", {
      "plugin.json": Buffer.from(
        JSON.stringify({ ...manifest, ...patch }),
      ).toString("base64"),
    }).bytes;
    expect(() => decodePackage(bytes)).toThrow("插件与当前 Modera 不兼容");
    expect(() => decodePackage(bytes)).toThrow("重新启动");
    expect(() => decodePackage(bytes)).toThrow(detail);
    expect(() => decodePackage(bytes)).not.toThrow("invalid_enum_value");
  },
);

it("reports malformed manifests separately from unsupported host contracts", () => {
  const { manifest } = pack();
  const bytes = pack("1.0.0", {
    "plugin.json": Buffer.from(
      JSON.stringify({ ...manifest, permissions: 42 }),
    ).toString("base64"),
  }).bytes;
  expect(() => decodePackage(bytes)).toThrow("插件清单格式无效");
  expect(() => decodePackage(bytes)).not.toThrow("升级");
});
async function setup(onRequest?: (url: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "modera-market-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  await mkdir(project);
  const registry = new ToolRegistry();
  const service = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    registry,
    [],
    { projects: () => [{ id: "p", path: project }] },
  );
  await service.initialize();
  cleanup.push(() => service.close());
  let current = pack();
  let badHash = false;
  let badIdentity = false;
  let failing = false;
  const repo = "example/plugin-market";
  const publicUrl = () =>
    `https://github.com/${repo}/releases/download/v${current.manifest.version}/fixture.moderax`;
  const api = `https://api.github.com/repos/${repo}/releases/assets/`;
  const request = (async (input: string | URL | Request) => {
    const url = String(input);
    await onRequest?.(url);
    if (failing) return new Response("offline", { status: 503 });
    if (url.includes("search/repositories"))
      return Response.json({ items: [] });
    if (
      url.startsWith("https://api.github.com/") &&
      (url.includes("/releases/latest") || url.includes("/releases/tags/"))
    )
      return Response.json({
        tag_name: `v${current.manifest.version}`,
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "plugin-release.json",
            size: 1000,
            url: api + "1",
            browser_download_url: `https://github.com/${repo}/releases/download/v${current.manifest.version}/plugin-release.json`,
          },
          {
            name: "fixture.moderax",
            size: current.bytes.length,
            url: api + "2",
            browser_download_url: publicUrl(),
          },
        ],
      });
    if (url.endsWith("plugin-release.json") || url === api + "1")
      return Response.json({
        format: 1,
        repository: badIdentity ? "impostor/plugin-market" : repo,
        tag: `v${current.manifest.version}`,
        entries: [
          {
            manifest: current.manifest,
            url: publicUrl(),
            sha256: badHash ? "0".repeat(64) : digest(current.bytes),
            bytes: current.bytes.length,
            ...compatibility,
            notes: "fixture release",
          },
        ],
      });
    if (url === publicUrl() || url === api + "2")
      return new Response(current.bytes);
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  const market = new PluginMarket(
    join(root, "market"),
    service,
    "0.1.0",
    false,
    undefined,
    request,
    0,
  );
  await market.initialize();
  const source = {
    mode: "github" as const,
    repositories: [repo],
    autoUpdate: false,
  };
  await market.configure(source);
  const install = async () => {
    const snap = await market.snapshot(true);
    await market.install("example.market", snap.entries[0]!.sha256);
  };
  return {
    root,
    project,
    registry,
    service,
    market,
    source,
    install,
    update: (value: ReturnType<typeof pack>) => {
      current = value;
    },
    badHash: () => {
      badHash = true;
    },
    badIdentity: () => {
      badIdentity = true;
    },
    offline: () => {
      failing = true;
    },
  };
}
it("removes retired experiments from saved sources and authenticated discovery", async () => {
  const requested: string[] = [];
  const { root, service } = await setup();
  const folder = join(root, "retired-market");
  await mkdir(folder);
  const retired = [
    "modera-ai/plugin-database",
    "modera-ai/plugin-evolution",
    "modera-ai/plugin-instructions",
    "modera-ai/plugin-glass-theme",
    "modera-ai/plugin-lsp",
    "modera-ai/plugin-openers",
    "modera-ai/plugin-genshin-theme",
    "modera-ai/plugin-starlight-theme",
  ];
  await writeFile(
    join(folder, "source.json"),
    JSON.stringify({
      mode: "github",
      repositories: [...retired, "example/plugin-market"],
      autoUpdate: false,
    }),
  );
  const request = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    if (url.includes("search/repositories"))
      return Response.json({
        items: retired.map((full_name) => ({ full_name })),
      });
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
  const market = new PluginMarket(
    folder,
    service,
    "0.1.0",
    false,
    undefined,
    request,
  );
  await market.initialize();
  const saved = JSON.parse(await readFile(join(folder, "source.json"), "utf8"));
  expect(saved.repositories).toEqual(["example/plugin-market"]);
  expect(saved.autoUpdate).toBe(false);
  await market.snapshot(true);
  expect(requested.some((url) => url.includes("example/plugin-market"))).toBe(
    true,
  );
  for (const repository of retired)
    expect(requested.some((url) => url.includes(`/repos/${repository}/`))).toBe(
      false,
    );
});
it.each([
  ["modera-ai/plugin-missing", 404, false],
  ["modera-ai/plugin-missing", 410, false],
  ["modera-ai/plugin-missing", 403, true],
  ["modera-ai/plugin-missing", 500, true],
  ["example/plugin-missing", 404, true],
])(
  "handles unavailable catalog source %s with HTTP %s",
  async (repository, status, reportsError) => {
    const { root, service } = await setup();
    const request = (async (input: string | URL | Request) =>
      String(input).includes("search/repositories")
        ? Response.json({ items: [] })
        : new Response("unavailable", { status })) as typeof fetch;
    const market = new PluginMarket(
      join(root, `missing-${status}-${repository.split("/")[0]}`),
      service,
      "0.1.0",
      false,
      undefined,
      request,
      0,
    );
    await market.initialize();
    await market.configure({ mode: "github", repositories: [repository] });
    const snapshot = await market.snapshot(true);
    expect(snapshot.entries).toEqual([]);
    if (reportsError) expect(snapshot.error).toContain(repository);
    else expect(snapshot.error).toBeUndefined();
  },
);
it("downloads GitHub binary packages, never executes on install, and detects asset tampering before activation", async () => {
  const { root, market, service, install, update } = await setup();
  update(
    pack("1.0.0", {
      "dist/index.cjs": Buffer.from("throw new Error('EXECUTED');").toString(
        "base64",
      ),
    }),
  );
  await install();
  const item = service.list("p").plugins[0]!;
  expect(item.state).toBe("inactive");
  expect(item.granted).toBe(false);
  expect(item.package).toBeDefined();
  const folder = join(
    root,
    "market/packages/example.market",
    item.package!.digest,
  );
  expect(await readFile(join(folder, "dist/icon.png"))).toEqual(
    Buffer.from([0, 255, 130, 3]),
  );
  await writeFile(join(folder, "dist/icon.png"), "tampered");
  await expect(
    localPluginSource(
      folder,
      undefined,
      decodePackage(
        pack("1.0.0", {
          "dist/index.cjs": Buffer.from(
            "throw new Error('EXECUTED');",
          ).toString("base64"),
        }).bytes,
      ).treeDigest,
    ),
  ).rejects.toThrow("content changed");
  expect(await market.versions("example.market")).toHaveLength(1);
});
it("classifies stale market selections and missing rollback versions", async () => {
  const { market } = await setup();
  await expect(
    market.install("example.market", "a".repeat(64)),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "plugin-market",
    retryable: true,
  });
  await expect(
    market.rollback("example.market", "a".repeat(64)),
  ).rejects.toMatchObject({
    code: "NOT_FOUND",
    source: "plugin-market",
    retryable: false,
  });
});
it("preserves settings on update, rollback and uninstall, and stages replacement while active", async () => {
  const { service, market, install, update } = await setup();
  await install();
  const config = await service.config.read("example.market", null);
  await service.updateConfig({
    id: "example.market",
    projectId: null,
    revision: config.revision,
    overrides: { greeting: "retained" },
  });
  const first = service.list("p").plugins[0]!.package!.digest;
  await service.setEnabled("example.market", null, true);
  update(pack("1.1.0"));
  await install();
  expect((await market.snapshot()).pendingUpdates).toHaveLength(1);
  await market.cancelPending();
  expect(service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  await service.setEnabled("example.market", null, false);
  await install();
  expect(service.list("p").plugins[0]!.granted).toBe(true);
  expect(service.list("p").plugins[0]!.manifest.version).toBe("1.1.0");
  await market.rollback("example.market", first);
  expect(service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  await service.uninstall("example.market");
  await market.rollback("example.market", first);
  expect(
    (await service.config.read("example.market", null)).overrides.greeting,
  ).toBe("retained");
  expect(service.list("p").plugins[0]!.state).toBe("inactive");
});
it("imports a selected local package over a GitHub package without inheriting its repository or grant", async () => {
  const { root, service, market, install } = await setup();
  await install();
  await service.setEnabled("example.market", null, true);
  await service.setEnabled("example.market", null, false);
  const config = await service.config.read("example.market", null);
  await service.updateConfig({
    id: "example.market",
    projectId: null,
    revision: config.revision,
    overrides: { greeting: "retained" },
  });
  const path = join(root, "local-update.moderax");
  await writeFile(path, pack("1.1.0").bytes);
  await market.importFile(path);
  expect(service.list("p").plugins[0]).toMatchObject({
    granted: false,
    manifest: { version: "1.1.0" },
    package: { source: "local" },
  });
  expect(service.list("p").plugins[0]!.package!.repository).toBeUndefined();
  expect(
    (await service.config.read("example.market", null)).overrides.greeting,
  ).toBe("retained");
});
it("queues a local import while a GitHub catalog refresh is running", async () => {
  const discoveryStarted = Promise.withResolvers<void>();
  const continueDiscovery = Promise.withResolvers<void>();
  const { root, market, service } = await setup(async (url) => {
    if (url.includes("search/repositories")) {
      discoveryStarted.resolve();
      await continueDiscovery.promise;
    }
  });
  const path = join(root, "queued-local.moderax");
  await writeFile(path, pack().bytes);
  const refreshing = market.snapshot(true);
  await discoveryStarted.promise;
  const importing = market.importFile(path);
  continueDiscovery.resolve();
  await Promise.all([refreshing, importing]);
  expect(service.list("p").plugins[0]).toMatchObject({
    manifest: { id: "example.market" },
    package: { source: "local" },
  });
});
it("still rejects a GitHub repository switch for an installed package", async () => {
  const { root, service, install } = await setup();
  await install();
  const item = service.list("p").plugins[0]!;
  const packed = pack();
  await expect(
    service.installPackage(
      join(root, "market/packages/example.market", item.package!.digest),
      {
        ...item.package!,
        source: "github:other/plugin-market",
        repository: "other/plugin-market",
        treeDigest: decodePackage(packed.bytes).treeDigest,
      },
    ),
  ).rejects.toThrow("Plugin update repository changed");
  expect(service.list("p").plugins[0]!.package!.repository).toBe(
    "example/plugin-market",
  );
});
it("restores the previous exact-manifest grant when a package update fails", async () => {
  const { root, project, service, install, update } = await setup();
  await install();
  await service.setEnabled("example.market", null, true);
  await service.setEnabled("example.market", null, false);
  expect(service.list("p").plugins[0]).toMatchObject({
    granted: true,
    manifest: { version: "1.0.0" },
  });
  update(pack("1.1.0"));
  vi.spyOn(service, "refresh").mockRejectedValueOnce(
    new Error("composition unavailable"),
  );
  await expect(install()).rejects.toThrow("composition unavailable");
  expect(service.list("p").plugins[0]).toMatchObject({
    granted: true,
    manifest: { version: "1.0.0" },
  });
  const reopened = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    new ToolRegistry(),
    [],
    { projects: () => [{ id: "p", path: project }] },
  );
  try {
    await reopened.initialize();
    expect(reopened.list("p").plugins[0]).toMatchObject({
      granted: true,
      manifest: { version: "1.0.0" },
    });
  } finally {
    await reopened.close();
  }
});
it("rejects forged release identity and corrupted downloads, and drops unavailable selections", async () => {
  const fixture = await setup();
  await fixture.market.snapshot(true);
  fixture.badIdentity();
  expect((await fixture.market.snapshot(true)).error).toContain(
    "repository or tag mismatch",
  );
  fixture.offline();
  const offline = await fixture.market.snapshot(true);
  expect(offline.entries).toHaveLength(0);
  expect(offline.error).toContain("503");
  const other = await setup();
  other.badHash();
  await expect(other.install()).rejects.toThrow("checksum");
  expect(other.service.list("p").plugins).toHaveLength(0);
});
it("rejects unsafe archive names, collisions, invalid base64 and missing entrypoints", () => {
  for (const path of [
    "../escape",
    "C:/escape",
    "\\escape",
    "dist/CON.txt",
    "dist/a.",
    "dist//a",
    "dist/a:b",
    "/absolute",
  ])
    expect(() => safePackagePath(path)).toThrow();
  expect(() =>
    decodePackage(pack("1.0.0", { "dist/Icon.png": "AA==" }).bytes),
  ).toThrow("collision");
  expect(() => decodePackage(pack("1.0.0", { dist: "AA==" }).bytes)).toThrow(
    "collision",
  );
  expect(() => decodePackage(pack("1.0.0", { x: "%%%" }).bytes)).toThrow(
    "encoding",
  );
  const { files } = pack();
  delete (files as Record<string, string>)["dist/index.cjs"];
  expect(() =>
    decodePackage(
      gzipSync(JSON.stringify({ format: 1, compatibility, files })),
    ),
  ).toThrow("entry");
});
it("enforces local package compatibility and bounded file counts", async () => {
  const { root, market } = await setup();
  const { files } = pack();
  const path = join(root, "incompatible.moderax");
  await writeFile(
    path,
    gzipSync(
      JSON.stringify({
        format: 1,
        compatibility: {
          ...compatibility,
          minHostVersion: "9.0.0",
          maxHostVersion: "10.0.0",
        },
        files,
      }),
    ),
  );
  await expect(market.importFile(path)).rejects.toMatchObject({
    code: "INVALID_STATE",
    source: "plugin-market",
    retryable: false,
  });
  for (let i = 0; i < 4096; i++)
    (files as Record<string, string>)[`files/${i}`] = "";
  expect(() =>
    decodePackage(
      gzipSync(JSON.stringify({ format: 1, compatibility, files })),
    ),
  ).toThrow("Too many");
});
it("rejects retired signed-source configuration without changing the GitHub source", async () => {
  const { market, source } = await setup();
  await expect(
    market.configure({
      url: "https://example.com/catalog.json",
      publicKey: "invalid",
    } as never),
  ).rejects.toThrow();
  expect((await market.snapshot()).source).toEqual(source);
});
it("migrates retired signed settings without requesting the catalog or parsing its key", async () => {
  const { root, service } = await setup();
  const folder = join(root, "legacy");
  await mkdir(folder);
  await writeFile(
    join(folder, "source.json"),
    JSON.stringify({
      mode: "signed",
      url: "https://old.invalid/catalog.json",
      publicKey: "broken PEM",
      autoUpdate: false,
    }),
  );
  const defaults = join(root, "default-market.json");
  await writeFile(
    defaults,
    JSON.stringify({
      mode: "github",
      repositories: ["modera-ai/plugin-kanban"],
      autoUpdate: true,
    }),
  );
  const request = vi.fn();
  const market = new PluginMarket(
    folder,
    service,
    "0.1.0",
    false,
    defaults,
    request,
  );
  await market.initialize();
  expect((await market.snapshot()).source).toEqual({
    mode: "github",
    repositories: ["modera-ai/plugin-kanban"],
    autoUpdate: false,
  });
  expect(request).not.toHaveBeenCalled();
  expect(await readFile(join(folder, "source.json"), "utf8")).not.toContain(
    "publicKey",
  );
});
it("rejects changed configuration shapes without losing the installed version", async () => {
  const fixture = await setup();
  await fixture.install();
  const changed = pack("2.0.0");
  changed.manifest.config.greeting.default = "changed schema default";
  changed.files["plugin.json"] = Buffer.from(
    JSON.stringify(changed.manifest),
  ).toString("base64");
  changed.bytes = gzipSync(
    JSON.stringify({ format: 1, compatibility, files: changed.files }),
  );
  fixture.update(changed);
  await expect(fixture.install()).rejects.toThrow("migration");
  expect(fixture.service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
});
it("adopts retained legacy optional plugins once, preserving an uninstall across restart", async () => {
  const { root } = await setup();
  const legacy = join(root, "legacy", "optional");
  await mkdir(join(legacy, "dist"), { recursive: true });
  const value = decodePackage(pack().bytes);
  for (const [name, bytes] of Object.entries(value.files))
    await writeFile(join(legacy, name), bytes);
  const preferences = join(root, "migration", "plugins.json");
  const create = () =>
    new PluginService(
      preferences,
      join(root, "migration/storage"),
      new ToolRegistry(),
      [],
      {
        pluginDirectories: [join(root, "legacy")],
        optionalDirectories: ["optional"],
      },
    );
  const service = create();
  await service.initialize();
  expect(service.list("p").plugins[0]!.origin).toBe("installed");
  expect(service.list("p").plugins[0]!.package!.source).toBe("legacy-bundled");
  await service.uninstall("example.market");
  await service.close();
  const reopened = create();
  await reopened.initialize();
  expect(reopened.list("p").plugins).toHaveLength(0);
  await reopened.close();
});

it("coalesces short-interval refreshes and exposes GitHub rate-limit reset", async () => {
  const { root, service } = await setup();
  let requests = 0;
  const request = (async () => {
    requests++;
    return Response.json({ items: [] });
  }) as typeof fetch;
  const market = new PluginMarket(
    join(root, "cooldown"),
    service,
    "0.1.0",
    false,
    undefined,
    request,
  );
  await market.initialize();
  await market.snapshot(true);
  const first = requests;
  await market.snapshot(true);
  expect(requests).toBe(first);
  const { download } =
    await import("../apps/desktop/src/main/plugins/plugin-market");
  await expect(
    download(
      "https://api.github.com/repos/example/fixture",
      1000,
      false,
      (async () =>
        new Response("quota", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": "1800000000",
          },
        })) as typeof fetch,
    ),
  ).rejects.toThrow("rate limit exceeded");
});
