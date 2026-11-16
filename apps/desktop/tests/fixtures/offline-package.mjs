import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { dirname, resolve, join, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { c } from "tar";
import { createHash } from "node:crypto";
const app = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
let preparing;
async function installationApi() {
  const output = join(app, `artifacts/test-packages/api-${process.pid}.cjs`);
  await mkdir(dirname(output), { recursive: true });
  await build({
    stdin: {
      contents: `export { PluginInstallationService } from "./src/main/plugins/packages/plugin-installation-service"; export { packOfflineInstallation } from "./src/main/plugins/packages/offline-installation";`,
      resolveDir: app,
    },
    outfile: output,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "cjs",
    tsconfig: join(app, "tsconfig.json"),
    logLevel: "silent",
  });
  return require(output);
}
/** Builds a real pnpm/offline fixture; it does not duplicate the receipt implementation. */
export async function offlineFixture(patch = {}, assets = {}) {
  const api = await (preparing ??= installationApi());
  const root = await mkdtemp(join(tmpdir(), "yomni-offline-fixture-"));
  try {
    const { id = "yomni.fixture", version = "0.1.0", ...declaration } = patch;
    const pkg = {
      name: "yomni-test-fixture",
      version,
      type: "commonjs",
      exports: "./dist/index.cjs",
      yomni: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    };
    const files = {
      "package.json": JSON.stringify(pkg),
      "yomni-manifest.json": JSON.stringify({
        title: "Fixture",
        permissions: [],
        declarations: {},
        ...declaration,
      }),
      "dist/index.cjs":
        "throw new Error('EXTRACTION_MUST_NOT_EXECUTE');exports.activate=()=>({});",
      ...assets,
    };
    for (const [path, content] of Object.entries(files)) {
      const file = join(root, "package", path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    const source = join(root, "source.tgz");
    await c({ file: source, gzip: true, cwd: root }, ["package"]);
    const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const prepared = await new api.PluginInstallationService(
      join(root, "installations"),
      "https://registry.npmjs.org/",
    ).installTarball(
      source,
      digest(await readFile(source)),
      new AbortController().signal,
    );
    const file = join(root, "fixture.yomni.tgz");
    const archive = await api.packOfflineInstallation(
      prepared.directory,
      prepared.generation,
      file,
    );
    return {
      bytes: await readFile(file),
      sourceBytes: await readFile(source),
      entry: {
        id,
        version,
        directory: "fixture",
        packageName: pkg.name,
        package: `fixture-${archive.generation.slice(0, 12)}.yomni.tgz`,
        sha256: archive.sha256,
        generation: archive.generation,
        platform: process.platform,
        arch: process.arch,
        modules: process.versions.modules,
        source: {
          repository: "example/fixture",
          commit: "a".repeat(40),
          dirty: false,
        },
      },
    };
  } finally {
    const checked = relative(tmpdir(), root);
    if (!checked || checked.startsWith("..") || isAbsolute(checked))
      throw new Error("Unsafe fixture cleanup");
    await rm(root, { recursive: true, force: true });
  }
}
