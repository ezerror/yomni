import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";
import { scanPluginDirectories } from "../src/main/plugins/plugin-directory";
import { inspectPluginPackage } from "../src/main/plugins/packages/inspect-package";
import { developmentPackageDigest } from "../src/main/plugins/packages/development-package";
import * as offline from "../src/main/plugins/packages/offline-installation";
import { packageDigest } from "../src/main/plugins/packages/package-digest";
import {
  readRevisionFiles,
  revisionDigest,
} from "../src/main/plugins/plugin-revisions";
import { writePluginPackage } from "./fixtures/plugin-package";

const roots: string[] = [];
const links: string[] = [];
const marker = "__yomniMetadataDiscoveryExecuted";
const globals = globalThis as typeof globalThis & Record<string, unknown>;
afterEach(async () => {
  delete globals[marker];
  for (const link of links.splice(0)) await unlink(link);
  for (const root of roots.splice(0)) {
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), "yomni-metadata-discovery-"));
  roots.push(root);
  return root;
}
const model = {
  id: "test.metadata",
  name: "Metadata discovery",
  version: "1.0.0",
  main: "index.cjs",
  permissions: [],
  frontends: { panel: { root: "ui", entry: "index.html" } },
};
async function resources(root: string) {
  await mkdir(join(root, "ui"), { recursive: true });
  await writeFile(join(root, "ui/index.html"), "<main>Panel</main>");
  await writeFile(
    join(root, "index.cjs"),
    `globalThis.${marker} = true; exports.activate = async () => ({});`,
  );
}
async function fixture(complete = true) {
  const directory = join(await temporary(), "plugin");
  await writePluginPackage(directory, model);
  if (complete) await resources(directory);
  return directory;
}
async function managed(blockedScripts: string[] = []) {
  const root = await temporary();
  const staging = join(root, "installation");
  const packageName = "fixture-test-metadata";
  const directory = join(staging, "node_modules", packageName);
  await writePluginPackage(directory, model);
  await resources(directory);
  const { manifest } = await inspectPluginPackage(directory);
  const receipt = JSON.stringify({
    format: 3,
    id: model.id,
    packageName,
    version: model.version,
    npmSha256: "a".repeat(64),
    pnpm: "11.28.5",
    ...offline.currentInstallationRuntime(),
    lockSha256: "b".repeat(64),
    links: [],
    manifest,
    blockedScripts,
  });
  await writeFile(join(staging, "receipt.json"), receipt);
  const installation = join(root, packageDigest(Buffer.from(receipt)));
  await rename(staging, installation);
  return {
    directory: join(installation, "node_modules", packageName),
    installation,
  };
}

describe("metadata-only plugin discovery", () => {
  it("lists an incomplete declaration without resolving resources or executing code", async () => {
    const directory = await fixture(false);
    const scanned = await scanPluginDirectories([join(directory, "..")], {
      discovery: "metadata",
    });
    expect(scanned.errors).toEqual([]);
    expect(scanned.sources.map((source) => source.manifest.id)).toEqual([
      model.id,
    ]);
    expect(globals[marker]).toBeUndefined();
    await expect(localPluginSource(directory)).rejects.toThrow();
    await expect(
      inspectPluginPackage(directory, { validateResources: false }),
    ).resolves.toMatchObject({ manifest: { id: model.id } });
    const source = scanned.sources[0]!;
    await expect(source.verify!()).rejects.toThrow();
    await expect(source.load()).rejects.toThrow();
    await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow();
    await resources(directory);
    await expect(source.verify!()).resolves.toBeUndefined();
    expect(globals[marker]).toBeUndefined();
    expect((await source.readFrontend!("panel", "index.html")).mime).toBe(
      "text/html",
    );
    expect(globals[marker]).toBeUndefined();
    expect(typeof (await source.load()).activate).toBe("function");
    expect(globals[marker]).toBe(true);
  });

  it("rejects a changed formal declaration before loading code or serving assets", async () => {
    const directory = await fixture();
    const source = await localPluginSource(directory, {
      discovery: "metadata",
    });
    await writePluginPackage(directory, { ...model, name: "Changed" });
    await expect(source.load()).rejects.toThrow("Plugin declaration changed");
    await expect(source.verify!()).rejects.toThrow(
      "Plugin declaration changed",
    );
    await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow(
      "Plugin declaration changed",
    );
    expect(globals[marker]).toBeUndefined();
  });

  it.each(["revision", "development"] as const)(
    "defers %s inventory and checks it on every code or asset demand",
    async (kind) => {
      const directory = await fixture();
      const digest =
        kind === "revision"
          ? revisionDigest(await readRevisionFiles(directory))
          : await developmentPackageDigest(directory);
      const invalid = await localPluginSource(directory, {
        discovery: "metadata",
        [kind]: "0".repeat(64),
      });
      await expect(
        localPluginSource(directory, { [kind]: "0".repeat(64) }),
      ).rejects.toThrow();
      await expect(
        invalid.readFrontend!("panel", "index.html"),
      ).rejects.toThrow();
      await expect(invalid.load()).rejects.toThrow();
      await expect(invalid.verify!()).rejects.toThrow();
      const source = await localPluginSource(directory, {
        discovery: "metadata",
        [kind]: digest,
      });
      await expect(
        source.readFrontend!("panel", "index.html"),
      ).resolves.toMatchObject({
        mime: "text/html",
      });
      await writeFile(join(directory, "ui/index.html"), "<main>Changed</main>");
      const message =
        kind === "revision"
          ? "Installed revision content changed"
          : "Development deployment changed";
      await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow(
        message,
      );
      await expect(source.load()).rejects.toThrow(message);
      await expect(source.verify!()).rejects.toThrow(message);
      expect(globals[marker]).toBeUndefined();
    },
  );

  it("verifies managed installation readiness on the first frontend request", async () => {
    const { directory } = await managed(["example@1.0.0"]);
    const source = await localPluginSource(directory, {
      discovery: "metadata",
    });
    await expect(localPluginSource(directory)).rejects.toThrow("not ready");
    await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow(
      "not ready",
    );
    await expect(source.load()).rejects.toThrow("not ready");
    await expect(source.verify!()).rejects.toThrow("not ready");
    expect(globals[marker]).toBeUndefined();
  });

  it("checks one managed installation for parallel assets and still validates each path", async () => {
    const { directory, installation } = await managed();
    await writeFile(join(directory, "ui/style.css"), "body{}");
    const source = await localPluginSource(directory, { discovery: "metadata" });
    const check = vi.spyOn(offline, "readPluginInstallation");
    try {
      const [html, style, invalid] = await Promise.allSettled(
        ["index.html", "style.css", "../index.cjs"].map((path) =>
          source.readFrontend!("panel", path),
        ),
      );
      expect(html).toMatchObject({
        status: "fulfilled",
        value: { mime: "text/html" },
      });
      expect(style).toMatchObject({
        status: "fulfilled",
        value: { mime: "text/css" },
      });
      expect(invalid).toMatchObject({ status: "rejected" });
      expect(check).toHaveBeenCalledOnce();
      const file = join(installation, "receipt.json");
      const receipt = await readFile(file);
      await writeFile(file, "{}");
      const read = () => source.readFrontend!("panel", "index.html");
      await expect(Promise.all([read(), read()])).rejects.toThrow(
        "receipt integrity",
      );
      await writeFile(file, receipt);
      await expect(read()).resolves.toMatchObject({ mime: "text/html" });
      expect(check).toHaveBeenCalledTimes(3);
    } finally {
      check.mockRestore();
    }
  });

  it("rechecks a managed receipt after a successful frontend read", async () => {
    const { directory, installation } = await managed();
    const source = await localPluginSource(directory, {
      discovery: "metadata",
    });
    await expect(
      source.readFrontend!("panel", "index.html"),
    ).resolves.toMatchObject({
      mime: "text/html",
    });
    await writeFile(join(installation, "receipt.json"), "{}");
    await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow(
      "receipt integrity",
    );
    await expect(source.load()).rejects.toThrow("receipt integrity");
    expect(globals[marker]).toBeUndefined();
  });

  it("preserves resource containment checks deferred by metadata discovery", async () => {
    const directory = await fixture(false);
    const source = await localPluginSource(directory, {
      discovery: "metadata",
    });
    const outside = await temporary();
    await writeFile(join(outside, "index.html"), "outside");
    await writeFile(
      join(directory, "index.cjs"),
      "exports.activate = () => ({});",
    );
    const link = join(directory, "ui");
    await symlink(outside, link, "junction");
    links.push(link);
    await expect(source.readFrontend!("panel", "index.html")).rejects.toThrow(
      "escapes",
    );
    await expect(source.load()).rejects.toThrow("escapes");
    expect(globals[marker]).toBeUndefined();
  });

  it("reads complete large metadata and still validates JSON and resource paths", async () => {
    const directory = await fixture(false);
    await writeFile(
      join(directory, "yomni-manifest.json"),
      " ".repeat(2 * 1024 * 1024 + 1) +
        JSON.stringify({ title: "Large declaration", permissions: [] }),
    );
    await expect(
      localPluginSource(directory, { discovery: "metadata" }),
    ).resolves.toBeDefined();
    await writeFile(join(directory, "yomni-manifest.json"), "{ invalid json");
    await expect(
      localPluginSource(directory, { discovery: "metadata" }),
    ).rejects.toThrow();
    const outside = await temporary();
    await writeFile(
      join(outside, "yomni-manifest.json"),
      JSON.stringify({ title: "Outside" }),
    );
    await writePluginPackage(directory, model);
    await rm(join(directory, "yomni-manifest.json"));
    // File symlinks require elevated privileges on Windows; a directory junction
    // provides the same escaped-parent case without requiring them.
    const parentLink = join(directory, "declaration");
    await symlink(outside, parentLink, "junction");
    links.push(parentLink);
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({
        name: "fixture-test-metadata",
        version: model.version,
        type: "commonjs",
        exports: "./index.cjs",
        yomni: {
          id: model.id,
          apiVersion: 1,
          runtime: "node",
          manifest: "./declaration/yomni-manifest.json",
        },
      }),
    );
    await expect(
      localPluginSource(directory, { discovery: "metadata" }),
    ).rejects.toThrow("escapes");
  });
});
