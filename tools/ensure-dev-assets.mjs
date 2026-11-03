import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const app = join(workspace, "apps/desktop");
const ui = join(workspace, "packages/ui");
const stateFile = join(app, "artifacts", "dev-asset-state.json");

export async function inputFingerprint(root, inputs) {
  const hash = createHash("sha256");
  async function visit(path) {
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (entry.isFile()) {
        hash.update(relative(root, file));
        hash.update(await readFile(file));
      }
    }
  }
  for (const input of inputs) {
    const path = join(root, input);
    if (!existsSync(path))
      throw new Error(`Development input missing: ${path}`);
    if ((await stat(path)).isDirectory()) await visit(path);
    else {
      hash.update(input);
      hash.update(await readFile(path));
    }
  }
  return hash.digest("hex");
}

function run(directory, ...args) {
  const npm = process.env.npm_execpath;
  if (!npm || !existsSync(npm)) throw new Error("Run through npm run");
  const result = spawnSync(process.execPath, [npm, ...args], {
    cwd: directory,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

export async function ensureDevAssets() {
  const state = await readFile(stateFile, "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
  const targets = [
    {
      name: "ui",
      root: ui,
      inputs: [
        "src",
        "scripts",
        "package.json",
        "../../package-lock.json",
        "tsconfig.json",
      ],
      outputs: [
        "dist/index.js",
        "dist/index.d.ts",
        "dist/styles.css",
        "dist/component-loaders.js",
        "dist/component-loaders.d.ts",
      ],
      build: () => {
        run(ui, "run", "build");
      },
    },
    {
      name: "devkit",
      root: app,
      inputs: [
        "../../packages/contracts/src",
        "../../packages/contracts/package.json",
        "../../packages/plugin-sdk/src",
        "../../packages/plugin-sdk/package.json",
        "../../packages/plugin-build/src",
        "../../packages/plugin-build/package.json",
        "../../packages/plugin-host/src",
        "../../packages/plugin-host/package.json",
        "src/main/plugins",
        "tools/plugin-build/build-devkit.mjs",
        "tools/plugin-build/build.d.mts",
        "package.json",
        "../../package-lock.json",
        "tsconfig.json",
      ],
      outputs: [
        "../../packages/contracts/dist/index.js",
        "../../packages/plugin-sdk/dist/index.js",
        "../../packages/plugin-build/dist/build.mjs",
        "../../packages/plugin-build/dist/package-parser.cjs",
        "artifacts/devkit-state.json",
      ],
      build: () => run(app, "run", "build:devkit"),
    },
    {
      name: "ui-runtime",
      root: join(workspace, "packages/ui-runtime"),
      inputs: ["src", "scripts", "package.json", "../../package-lock.json"],
      outputs: ["dist/index.js", "dist/index.css", "dist/exports.json"],
      build: () => run(join(workspace, "packages/ui-runtime"), "run", "build"),
    },
  ];
  for (const target of targets) {
    const fingerprint = await inputFingerprint(target.root, target.inputs);
    if (
      state[target.name] === fingerprint &&
      target.outputs.every((file) => existsSync(join(target.root, file)))
    ) {
      console.log(`[dev:prepare] ${target.name} unchanged`);
      continue;
    }
    console.log(`[dev:prepare] building ${target.name}`);
    target.build();
    state[target.name] = await inputFingerprint(target.root, target.inputs);
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(state) + "\n");
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await ensureDevAssets();
