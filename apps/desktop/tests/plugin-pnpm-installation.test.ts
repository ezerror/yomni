import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  stat,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { c } from "tar";
import {
  importOfflineInstallation,
  packOfflineInstallation,
  readPluginInstallation,
} from "../src/main/plugins/packages/offline-installation";
import { PluginInstallationService } from "../src/main/plugins/packages/plugin-installation-service";
import { packageDigest } from "../src/main/plugins/packages/package-digest";
import * as pnpm from "../src/main/plugins/packages/pnpm-runner";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const inside = relative(tmpdir(), root);
    if (!inside || inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Unsafe test cleanup");
    await rm(root, { recursive: true, force: true });
  }
});
async function fixture(
  version = "1.0.0",
  script = true,
  dependencies: Record<string, string> = { "is-number": "7.0.0" },
) {
  const root = await mkdtemp(join(tmpdir(), "pal-real-pnpm-"));
  roots.push(root);
  const directory = join(root, "package");
  await mkdir(join(directory, "dist"), { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "@example/pal-install-fixture",
      version,
      type: "module",
      exports: "./dist/index.js",
      dependencies,
      scripts: {
        prepare:
          "node -e \"require('fs').writeFileSync('UNEXPECTED_PREPARE','executed')\"",
        ...(script
          ? {
              postinstall:
                "node -e \"require('fs').writeFileSync('UNEXPECTED_SCRIPT',JSON.stringify({abi:process.versions.modules,runtime:process.env.npm_config_runtime,target:process.env.npm_config_target,headers:process.env.npm_config_disturl,httpProxy:process.env.HTTP_PROXY,httpsProxy:process.env.HTTPS_PROXY,noProxy:process.env.NO_PROXY}))\"",
            }
          : {}),
      },
      pal: {
        id: "example.install",
        apiVersion: 1,
        runtime: "node",
        manifest: "./dist/pal-manifest.json",
      },
    }),
  );
  await writeFile(
    join(directory, "dist/pal-manifest.json"),
    JSON.stringify({ title: "Install fixture", permissions: [] }),
  );
  await writeFile(
    join(directory, "dist/index.js"),
    dependencies["is-number"]
      ? 'import isNumber from "is-number"; export const result = isNumber(42);'
      : "export const result = true;",
  );
  const archive = join(root, "plugin.tgz");
  await c({ file: archive, gzip: true, cwd: root }, ["package"]);
  return { root, archive, sha256: packageDigest(await readFile(archive)) };
}

describe("pnpm-backed plugin preparation", () => {
  it("prepares and explicitly rebuilds a local package offline without changing the normal install default", async () => {
    const run = vi.spyOn(pnpm, "runPluginPnpm");
    try {
      const { root, archive, sha256 } = await fixture("1.0.0", true, {});
      const service = new PluginInstallationService(
        join(root, "installations"),
        "https://registry.npmjs.org/",
      );
      const signal = new AbortController().signal;
      const network = {
        HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "localhost",
      };
      const blocked = await service.installTarball(
        archive,
        sha256,
        signal,
        undefined,
        undefined,
        [],
        { offline: true, network },
      );
      expect(blocked.ready).toBe(false);
      const result = await service.installTarball(
        archive,
        sha256,
        signal,
        undefined,
        undefined,
        ["@example/pal-install-fixture@1.0.0"],
        { offline: true, network },
      );
      expect(result.ready).toBe(true);
      expect(result.receipt.blockedScripts).toEqual([]);
      const script = JSON.parse(
        await readFile(
          join(
            result.directory,
            "node_modules/@example/pal-install-fixture/UNEXPECTED_SCRIPT",
          ),
          "utf8",
        ),
      );
      expect(script.abi).toBe(process.versions.modules);
      expect(script).toMatchObject({
        httpProxy: network.HTTP_PROXY,
        httpsProxy: network.HTTPS_PROXY,
        noProxy: network.NO_PROXY,
      });
      expect(
        run.mock.calls.every(([options]) => options.network === network),
      ).toBe(true);
      expect(run.mock.calls.map(([options]) => options.mode)).toEqual([
        "resolve",
        "install",
        "resolve",
        "install",
        "rebuild",
      ]);
      expect(
        run.mock.calls.every(([options]) => options.offline === true),
      ).toBe(true);
      run.mockClear();
      const next = await fixture("1.0.1", false, {});
      await service.installTarball(next.archive, next.sha256, signal);
      expect(run.mock.calls.map(([options]) => options.mode)).toEqual([
        "resolve",
        "install",
      ]);
      expect(
        run.mock.calls.every(([options]) => options.offline === undefined),
      ).toBe(true);
      expect(
        run.mock.calls.every(([options]) => options.network === undefined),
      ).toBe(true);
    } finally {
      run.mockRestore();
    }
  }, 60000);

  it.runIf(
    (process.env.YOMNI_REAL_PNPM_TEST ?? process.env.PAL_REAL_PNPM_TEST) ===
      "1",
  )(
    "runs explicitly approved dependency builds through pnpm",
    async () => {
      const { root, archive, sha256 } = await fixture();
      const service = new PluginInstallationService(
        join(root, "installations"),
        "https://registry.npmjs.org/",
      );
      const signal = new AbortController().signal;
      const blocked = await service.installTarball(archive, sha256, signal);
      expect(blocked.ready).toBe(false);
      expect(blocked.receipt.blockedScripts).toContain(
        "@example/pal-install-fixture@1.0.0",
      );
      const ready = await service.installTarball(
        archive,
        sha256,
        signal,
        undefined,
        undefined,
        blocked.receipt.blockedScripts,
      );
      expect(ready.ready).toBe(true);
      const built = JSON.parse(
        await readFile(
          join(
            ready.directory,
            "node_modules/@example/pal-install-fixture/UNEXPECTED_SCRIPT",
          ),
          "utf8",
        ),
      );
      expect(built).toEqual({
        abi: process.versions.modules,
        ...(process.versions.electron
          ? {
              runtime: "electron",
              target: process.versions.electron,
              headers: "https://www.electronjs.org/headers",
            }
          : {}),
      });
      await expect(
        stat(
          join(
            ready.directory,
            "node_modules/@example/pal-install-fixture/UNEXPECTED_PREPARE",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await readPluginInstallation(ready.directory, ready.generation);
    },
    30_000,
  );
  it("rejects wrong bytes before running the package manager and removes staging", async () => {
    const { root, archive } = await fixture();
    const installations = join(root, "installations");
    await expect(
      new PluginInstallationService(
        installations,
        "https://registry.npmjs.org/",
      ).installTarball(archive, "0".repeat(64), new AbortController().signal),
    ).rejects.toThrow("integrity");
    expect(await readdir(installations)).toEqual([]);
  });

  it.runIf(
    (process.env.YOMNI_REAL_PNPM_TEST ?? process.env.PAL_REAL_PNPM_TEST) ===
      "1",
  )(
    "installs real npm dependencies without scripts or host module injection",
    async () => {
      const { root, archive, sha256 } = await fixture();
      const service = new PluginInstallationService(
        join(root, "installations"),
        "https://registry.npmjs.org/",
      );
      const result = await service.installTarball(
        archive,
        sha256,
        new AbortController().signal,
        (text) => process.stdout.write(text),
      );
      expect(result.ready).toBe(false);
      expect(result.receipt).not.toHaveProperty("files");
      expect(
        (
          await stat(
            join(
              result.directory,
              "node_modules/@example/pal-install-fixture/dist/index.js",
            ),
          )
        ).nlink,
      ).toBe(1);
      expect(result.receipt.blockedScripts).toEqual([
        "@example/pal-install-fixture@1.0.0",
      ]);
      expect(result.receipt.pnpm).toBe("11.28.5");
      const packageDirectory = join(
        result.directory,
        "node_modules/@example/pal-install-fixture",
      );
      expect(await readdir(packageDirectory)).not.toContain(
        "UNEXPECTED_SCRIPT",
      );
      // Trusted fixture only: direct import proves standard ESM resolves its own dependency.
      expect(
        (
          await import(
            pathToFileURL(join(packageDirectory, "dist/index.js")).href
          )
        ).result,
      ).toBe(true);
      const offlineFile = join(root, "plugin.pal.tgz");
      const offline = await packOfflineInstallation(
        result.directory,
        result.generation,
        offlineFile,
      );
      const restored = await importOfflineInstallation(
        offlineFile,
        offline,
        join(root, "offline"),
      );
      expect(restored.receipt.links).toEqual(result.receipt.links);
      expect(
        (
          await import(
            pathToFileURL(
              join(
                restored.directory,
                "node_modules/@example/pal-install-fixture/dist/index.js",
              ),
            ).href
          )
        ).result,
      ).toBe(true);
      await expect(
        importOfflineInstallation(offlineFile, offline, join(root, "offline")),
      ).rejects.toThrow();
      await expect(
        readPluginInstallation(restored.directory, restored.generation),
      ).resolves.toMatchObject({ generation: restored.generation });
      await writeFile(
        join(
          restored.directory,
          "node_modules/@example/pal-install-fixture/dist/index.js",
        ),
        "modified",
      );
      await expect(
        readPluginInstallation(restored.directory, restored.generation),
      ).resolves.toMatchObject({ ready: false });
      const next = await fixture("1.0.1", false);
      const ready = await service.installTarball(
        next.archive,
        next.sha256,
        new AbortController().signal,
      );

      await expect(
        service.installTarball(
          archive,
          "0".repeat(64),
          new AbortController().signal,
        ),
      ).rejects.toThrow("integrity");

      await expect(
        readFile(
          join(
            ready.directory,
            "node_modules/@example/pal-install-fixture/UNEXPECTED_PREPARE",
          ),
        ),
      ).rejects.toThrow();
      const repeated = await service.installTarball(
        next.archive,
        next.sha256,
        new AbortController().signal,
      );
      expect(repeated.generation).toBe(ready.generation);
      await expect(
        readPluginInstallation(ready.directory, ready.generation),
      ).resolves.toMatchObject({ ready: true });
      const cancelled = new AbortController();
      await expect(
        service.installTarball(archive, sha256, cancelled.signal, () =>
          cancelled.abort(),
        ),
      ).rejects.toThrow("cancelled");

      expect(await readdir(join(root, "installations"))).not.toEqual(
        expect.arrayContaining([expect.stringMatching(/^\.prepare-/)]),
      );
    },
    180_000,
  );
});
