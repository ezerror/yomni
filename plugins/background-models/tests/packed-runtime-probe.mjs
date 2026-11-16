import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { cp, mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const [mode, target] = process.argv.slice(2);
if (mode === "--worker") {
  for (const name of ["background-models", "local-embeddings"]) {
    const module = await import(
      pathToFileURL(join(target, name, "package/dist/index.cjs")).href
    );
    const activate = module.activate ?? module.default?.activate;
    const controller = new AbortController();
    const cleanups = [];
    const contributions = await activate({
      pluginId: `yomni.${name}`,
      storagePath: join(target, "data", name),
      signal: controller.signal,
      grantedPermissions: new Set(),
      lifetime: {
        defer: (callback) => cleanups.push(callback),
        finalize: () => () => {},
      },
      services: { profiles: { call: async () => [] } },
    });
    const context = { caller: "probe", signal: controller.signal, depth: 0 };
    const rows = await contributions.services[
      `yomni.${name}.catalog`
    ].methods.list.call({}, context);
    assert(Array.isArray(rows));
    if (name === "local-embeddings") {
      assert(
        rows.length > 20,
        "The pinned offline catalog must be embedded in the package",
      );
      assert(rows.every((row) => !row.installed && !row.enabled));
    } else assert.deepEqual(rows, []);
    controller.abort();
    for (const close of cleanups.reverse()) await close();
  }
  console.log(
    JSON.stringify({
      runtime: process.versions.electron ? "electron" : "node",
      activation: true,
      offlineCatalog: true,
      outsideRepository: target,
    }),
  );
} else {
  const root = await mkdtemp(join(tmpdir(), "yomni-background-packed-"));
  try {
    for (const name of ["background-models", "local-embeddings"]) {
      const path = join(root, name);
      await mkdir(path);
      execFileSync(
        "tar",
        [
          "-xf",
          join(
            repo,
            `plugins/${name}/release/plugin-npm/anypal-plugin-${name}-1.0.0.tgz`,
          ),
          "-C",
          path,
        ],
        { windowsHide: true },
      );
      const pkg = JSON.parse(
        await readFile(join(path, "package/package.json"), "utf8"),
      );
      assert.deepEqual(Object.keys(pkg.dependencies), ["zod"]);
    }
    // Copy the only production dependency, without workspace links or module search fallbacks.
    await mkdir(join(root, "node_modules"));
    await cp(
      dirname(require.resolve("zod/package.json")),
      join(root, "node_modules/zod"),
      { recursive: true, dereference: true },
    );
    for (const binary of [process.execPath, require("electron")]) {
      const output = execFileSync(
        binary,
        [fileURLToPath(import.meta.url), "--worker", root],
        {
          cwd: root,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "" },
          windowsHide: true,
          encoding: "utf8",
        },
      );
      process.stdout.write(output);
    }
  } finally {
    const part = relative(tmpdir(), root);
    if (!part || part.startsWith("..") || isAbsolute(part))
      throw new Error("Unsafe packed probe cleanup");
    await rm(root, { recursive: true, force: true });
  }
}
