import { it, expect } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  rmdir,
  writeFile,
  readFile,
  readdir,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  productFixture,
  installerFixture,
} from "./fixtures/bundled-product.mjs";
import {
  archiveBundledPlugins,
  selectBundledPlugins,
  stageBundledPlugins,
  verifyBundledProduct,
} from "../tools/distribution/bundled-product.mjs";
import { inspectInstaller } from "../tools/distribution/installer-inventory.mjs";
import { physicalFiles } from "../tools/distribution/physical-files.mjs";
import { productBrand } from "../../../tools/product-brand.mjs";

async function withFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "yomni-bundled-product-"));
  try {
    await run(await productFixture(root));
  } finally {
    await physicalFiles.rm(root, { recursive: true, force: true });
  }
}

it("derives and verifies a product subset from the same lock without source or downloads", () =>
  withFixture(async (f) => {
    await writeFile(join(f.packages, "unselected.yomni.tgz"), "old archive");
    const staged = join(f.root, "staged");
    const selected = await stageBundledPlugins(
      f.packages,
      f.config,
      staged,
      "0.1.0",
      join(f.root, "stage-cache"),
    );
    expect(selected).toEqual(f.lock);
    expect(
      JSON.parse(await readFile(join(staged, "lock.json"), "utf8")),
    ).toEqual(f.lock);
    expect((await readdir(staged)).sort()).toEqual(
      [
        "lock.json",
        ...selected.plugins.map((plugin) => plugin.directory),
      ].sort(),
    );
    const actual = await verifyBundledProduct(f.product, selected);
    expect(actual.bundledPlugins).toEqual([
      { id: "yomni.fixture", version: "0.1.0" },
    ]);
    expect(() =>
      selectBundledPlugins(f.lock, {
        profiles: { default: { plugins: { missing: {} } } },
      }),
    ).toThrow("missing");
  }));

it("rejects changed provenance, invalid composition and unexpected package files", () =>
  withFixture(async (f) => {
    const expected = structuredClone(f.lock);
    expected.plugins[0].source.commit = "b".repeat(40);
    await expect(verifyBundledProduct(f.product, expected)).rejects.toThrow(
      "source lock",
    );
    await writeFile(
      join(f.product, "resources/plugins/extra.yomni.tgz"),
      "extra",
    );
    await expect(verifyBundledProduct(f.product)).rejects.toThrow(
      "Unexpected file",
    );
  }));

it("verifies bundled plugins in ASAR and rejects a second loose copy", () =>
  withFixture(async (f) => {
    const resources = join(f.product, "resources");
    const packages = join(resources, "plugins");
    const archivedDirectory = f.entry.directory;
    expect(await archiveBundledPlugins(resources, f.lock)).toBe(
      join(resources, "plugins.asar"),
    );
    expect((await readdir(packages)).sort()).toEqual([
      "layout.json",
      "lock.json",
    ]);
    expect((await verifyBundledProduct(f.product, f.lock)).lock).toEqual(
      f.lock,
    );
    await mkdir(join(packages, archivedDirectory));
    await expect(verifyBundledProduct(f.product, f.lock)).rejects.toThrow(
      "Unexpected file",
    );
    await rmdir(join(packages, archivedDirectory));
    await physicalFiles.unlink(join(resources, "plugins.asar"));
    await expect(verifyBundledProduct(f.product, f.lock)).rejects.toThrow(
      "Missing bundled plugin archive",
    );
  }));

it("keeps an otherwise archivable package loose when it ships an executable", () =>
  withFixture(async (f) => {
    const resources = join(f.product, "resources");
    await writeFile(
      join(resources, "plugins", f.entry.directory, "program.exe"),
      "fixture executable",
    );
    expect(await archiveBundledPlugins(resources, f.lock)).toBeUndefined();
    expect((await verifyBundledProduct(f.product, f.lock)).lock).toEqual(
      f.lock,
    );
  }));

it("refuses corrupt source packages before producing a product lock", () =>
  withFixture(async (f) => {
    await writeFile(join(f.packages, f.entry.package), "corrupt");
    await expect(
      stageBundledPlugins(
        f.packages,
        f.config,
        join(f.root, "staged"),
        "0.1.0",
        join(f.root, "cache"),
      ),
    ).rejects.toThrow();
    await expect(readFile(join(f.root, "staged/lock.json"))).rejects.toThrow();
  }));

it.each([
  { args: [], settings: "7/BCJ2", customEnvironment: true },
  { args: [], settings: "5/BCJ/8MiB" },
  { args: ["--compact"], settings: "9/auto" },
  { args: ["--level=4"], settings: "4/BCJ" },
  { args: ["--level=5"], settings: "5/BCJ" },
  { args: ["--balanced"], settings: "5/BCJ/8MiB" },
  { args: ["--fast"], settings: "3/BCJ" },
])(
  "passes the $settings compression settings and retains the builder log on failure",
  ({ args, settings, customEnvironment }) =>
    withFixture(async (f) => {
      await writeFile(join(f.product, productBrand.executable), "");
      await writeFile(join(f.product, "resources/yomni.ico"), "");
      const builder = join(f.root, "builder.cjs");
      const preload = join(f.root, "resolve-builder.mjs");
      const finish = join(f.root, "finish-builder");
      await writeFile(
        preload,
        `
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "electron-builder/cli.js") {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(builder).href)} };
    }
    return nextResolve(specifier, context);
  },
});
`,
      );
      await writeFile(
        builder,
        `
const { existsSync } = require("node:fs");
console.log("compressing product");
const dictionary = process.env.YOMNI_BALANCED_INSTALLER === "1" ? "/8MiB" : "";
console.log(process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL + "/" + (process.env.ELECTRON_BUILDER_7Z_FILTER ?? "auto") + dictionary);
console.error("builder diagnostic");
const wait = setInterval(() => {
  if (!existsSync(process.env.YOMNI_TEST_FINISH_BUILDER)) return;
  clearInterval(wait);
  console.error("compression failed");
  process.exitCode = 37;
}, 20);
`,
      );
      const script = fileURLToPath(
        new URL("../tools/distribution/package-installer.mjs", import.meta.url),
      );
      const child = spawn(
        process.execPath,
        ["--import", pathToFileURL(preload).href, script, f.product, ...args],
        {
          cwd: f.root,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(
                ([key]) => key.toLowerCase() !== "npm_execpath",
              ),
            ),
            YOMNI_TEST_FINISH_BUILDER: finish,
            ELECTRON_BUILDER_COMPRESSION_LEVEL:
              customEnvironment || args.length ? "7" : undefined,
            ELECTRON_BUILDER_7Z_FILTER:
              customEnvironment || args.length ? "BCJ2" : undefined,
          },
          windowsHide: true,
        },
      );
      const done = once(child, "close");
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      let logPath;
      try {
        await expect
          .poll(
            async () => {
              logPath = /^Installer build log: (.*)$/m.exec(stdout)?.[1];
              return logPath ? readFile(logPath, "utf8") : "";
            },
            { timeout: 10_000 },
          )
          .toContain("builder diagnostic");
        const lines = (await readFile(logPath, "utf8")).split(/\r?\n/);
        expect(lines).toContain("compressing product");
        expect(lines).toContain(settings);
        expect(child.exitCode).toBeNull();
      } finally {
        await writeFile(finish, "");
        await done;
      }
      expect(child.exitCode).not.toBe(0);
      expect(stderr).toContain("Installer build failed (exit code 37)");
      expect(stderr).toContain(logPath);
      expect(await readFile(logPath, "utf8")).toContain("compression failed");
      await expect(
        readFile(join(dirname(logPath), "integrity.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }),
  20_000,
);

it.runIf(process.platform === "win32")(
  "verifies actual installer archives and rejects duplicate members and altered package bytes",
  () =>
    withFixture(async (f) => {
      let installer = await installerFixture(f);
      expect(
        (await inspectInstaller(await readFile(installer), f.lock)).lock,
      ).toEqual(f.lock);
      installer = await installerFixture(f, ["resources/plugins/lock.json"]);
      await expect(
        inspectInstaller(await readFile(installer), f.lock),
      ).rejects.toThrow(/duplicated|inventory/);
      await writeFile(
        join(f.product, "resources/plugins", f.entry.directory, "package.json"),
        "corrupt",
      );
      installer = await installerFixture(f);
      await expect(
        inspectInstaller(await readFile(installer), f.lock),
      ).rejects.toThrow();
    }),
);
