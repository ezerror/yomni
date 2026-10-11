import { pluginPath } from "../tools/workspace-paths.mjs";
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
import { createServer } from "node:http";
import { generateKeyPairSync, sign } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
async function setup() {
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
  const keys = generateKeyPairSync("ed25519");
  let current = pack();
  let badHash = false;
  let badSignature = false;
  let failing = false;
  const server = createServer((req, res) => {
    if (failing) {
      res.writeHead(503);
      res.end();
      return;
    }
    if (req.url === "/catalog.json") {
      const payload = Buffer.from(
        JSON.stringify({
          format: 1,
          entries: [
            {
              manifest: current.manifest,
              url: base + "/package",
              sha256: badHash ? "0".repeat(64) : digest(current.bytes),
              bytes: current.bytes.length,
              ...compatibility,
              notes: "fixture release",
            },
          ],
        }),
      );
      res.end(
        JSON.stringify({
          payload: payload.toString("base64"),
          signature: (badSignature
            ? Buffer.alloc(64)
            : sign(null, payload, keys.privateKey)
          ).toString("base64"),
        }),
      );
    } else res.end(current.bytes);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const market = new PluginMarket(join(root, "market"), service, "0.1.0", true);
  await market.initialize();
  const source = {
    url: base + "/catalog.json",
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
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
    badSignature: () => {
      badSignature = true;
    },
    offline: () => {
      failing = true;
    },
  };
}
it("downloads signed binary packages, never executes on install, and detects asset tampering before activation", async () => {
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
it("preserves settings on update, rollback and uninstall, and refuses replacement while active", async () => {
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
  await expect(install()).rejects.toThrow("Disable");
  expect(service.list("p").plugins[0]!.manifest.version).toBe("1.0.0");
  await service.setEnabled("example.market", null, false);
  await install();
  expect(service.list("p").plugins[0]!.granted).toBe(false);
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
it("rejects invalid signatures and corrupted downloads; an offline refresh keeps only the previously verified catalog", async () => {
  const fixture = await setup();
  await fixture.market.snapshot(true);
  fixture.badSignature();
  expect((await fixture.market.snapshot(true)).error).toContain("signature");
  fixture.offline();
  const offline = await fixture.market.snapshot(true);
  expect(offline.entries).toHaveLength(1);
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
it("rejects HTTP production sources and a foreign signing key", async () => {
  const { root, service, source } = await setup();
  const production = new PluginMarket(
    join(root, "production"),
    service,
    "0.1.0",
  );
  await production.initialize();
  await expect(production.configure(source)).rejects.toThrow("HTTPS");
  const fixture = await setup();
  await fixture.market.configure({
    ...fixture.source,
    publicKey: source.publicKey,
  });
  expect((await fixture.market.snapshot(true)).error).toContain("signature");
  expect((await fixture.market.snapshot()).entries).toHaveLength(0);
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
it.runIf(process.env.MODERA_INTEGRATION === "1")(
  "release tooling signs all independent packages including Luca binary assets",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "modera-packaging-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const key = join(directory, "test-only.pem");
    await promisify(execFile)(process.execPath, [
      resolve("core/tools/marketplace/keygen.mjs"),
      key,
    ]);
    await promisify(execFile)(process.execPath, [
      pluginPath("../tools/package.mjs"),
      "--out",
      directory,
      "--key",
      key,
      "--repo",
      "example/fixture",
      "--tag",
      "test",
    ]);
    const path = (await readdir(directory)).find(
      (name) =>
        name.startsWith("modera.luca-stage-") && name.endsWith(".moderax"),
    )!;
    const value = decodePackage(await readFile(join(directory, path)));
    expect(value.manifest.id).toBe("modera.luca-stage");
    expect(Object.keys(value.files).some((name) => name.endsWith(".glb"))).toBe(
      true,
    );
    expect(value.manifest.icon).toMatch(/^data:image\/png;base64,/);
    const { service } = await setup();
    const source = JSON.parse(
      await readFile(join(directory, "market-source.json"), "utf8"),
    );
    await writeFile(join(directory, "source.json"), JSON.stringify(source));
    const envelope = JSON.parse(
      await readFile(join(directory, "catalog.json"), "utf8"),
    );
    await writeFile(join(directory, "cache.json"), JSON.stringify(envelope));
    // Catalog persistence is the same signed envelope as the public release, never executable code.
    await writeFile(
      join(directory, "catalog.json"),
      JSON.stringify({ source, envelope, fetchedAt: new Date().toISOString() }),
    );
    const market = new PluginMarket(directory, service, "0.1.0");
    await market.initialize();
    const snapshot = await market.snapshot();
    const selection = JSON.parse(
      await readFile(pluginPath("../market-plugins.json"), "utf8"),
    );
    expect(snapshot.entries.map((entry) => entry.manifest.id).sort()).toEqual(
      selection.packages.map((name: string) => `modera.${name}`).sort(),
    );
    for (const entry of snapshot.entries) {
      const bytes = await readFile(
        join(directory, new URL(entry.url).pathname.split("/").at(-1)!),
      );
      expect(digest(bytes)).toBe(entry.sha256);
      expect(decodePackage(bytes).manifest.id).toBe(entry.manifest.id);
    }
  },
);
