import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import ts from "typescript";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const packages = resolve(root, "../../packages");
const names = ["contracts", "plugin-sdk"];
// Emit declarations from the same sources without exposing monorepo paths.
const sources = names.flatMap((name) =>
  ts.sys.readDirectory(join(packages, name, "src"), [".ts", ".tsx"]),
);
const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
if (config.error)
  throw new Error(
    ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
  );
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram(sources, {
  ...parsed.options,
  noEmit: false,
  declaration: true,
  emitDeclarationOnly: true,
  noEmitOnError: true,
  rootDir: packages,
  outDir: join(root, "artifacts/devkit-types"),
});
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length)
  throw new Error(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCanonicalFileName: (p) => p,
      getCurrentDirectory: () => root,
      getNewLine: () => "\n",
    }),
  );
const writes = [];
const emitted = program.emit(undefined, (file, content) => {
  const parts = relative(join(root, "artifacts/devkit-types"), file).split(
    /[\\/]/,
  );
  const [name, source, ...rest] = parts;
  if (!names.includes(name) || source !== "src")
    throw new Error("Unexpected declaration output: " + file);
  const target = join(packages, name, "dist/types", ...rest);
  const fixed = content.replace(
    /(from\s+|import\()(["'])(\.[^"']+)\2/g,
    (full, prefix, quote, path) =>
      `${prefix}${quote}${/\.[cm]?js$/.test(path) ? path : path + ".js"}${quote}`,
  );
  writes.push(
    mkdir(dirname(target), { recursive: true }).then(() =>
      writeFile(target, fixed),
    ),
  );
});
if (emitted.emitSkipped) throw new Error("Declaration emit failed");
await Promise.all(writes);

for (const name of names) {
  const dir = join(packages, name);
  const entries =
    name === "contracts"
      ? Object.fromEntries(
          [
            "index",
            "plugin",
            "agent",
            "desktop-entry",
            "workspace",
            "workspace-resources",
            "content",
            "conversation",
            "conversation-records",
            "run-state",
            "model-profiles",
            "model-inference",
            "frontend-services",
            "secure-storage",
            "management",
            "notifications-entry",
            "connectors-entry",
          ].map((entry) => [entry, `src/${entry}.ts`]),
        )
      : {
          index: "src/index.ts",
          agent: "src/agent.ts",
          desktop: "src/desktop.ts",
          workspace: "src/workspace.ts",
          "workspace-resources": "src/workspace-resources.ts",
          "frontend-services": "src/frontend-services.ts",
          content: "src/content.ts",
          conversation: "src/conversation.ts",
          "conversation-records": "src/conversation-records.ts",
          "run-state": "src/run-state.ts",
          management: "src/management.ts",
          notifications: "src/notifications.ts",
          connectors: "src/connectors.ts",
          frontend: "src/frontend-entry.ts",
          react: "src/react.tsx",
          slots: "src/slots.ts",
          "public-capabilities": "src/public-capabilities.ts",
          "public-interaction-view": "src/public-interaction-view.ts",
          browser: "src/browser/index.ts",
          paths: "src/paths.ts",
          "workspace-path": "src/workspace-path.ts",
          "workspace-fs": "src/workspace-fs.ts",
          "workspace-process": "src/workspace-process.ts",
          "workspace-transport": "src/workspace-transport.ts",
        };
  for (const [entry, source] of Object.entries(entries))
    for (const format of ["esm", "cjs"]) {
      await build({
        entryPoints: [join(dir, source)],
        outfile: join(dir, "dist", entry + (format === "esm" ? ".js" : ".cjs")),
        bundle: true,
        packages: "external",
        platform: ["react", "frontend"].includes(entry) ? "browser" : "node",
        format,
        target: "es2022",
        jsx: "automatic",
        tsconfigRaw: {},
        logLevel: "silent",
      });
    }
}
// Remove retired entry outputs from previous local builds before packing the SDK.
for (const entry of [
  "presentation.js",
  "presentation.cjs",
  "net.js",
  "net.cjs",
  "types/presentation.d.ts",
])
  await rm(join(packages, "plugin-sdk/dist", entry), { force: true });
const tool = join(packages, "plugin-build");
await mkdir(join(tool, "dist"), { recursive: true });
for (const obsolete of [
  "manifest.cjs",
  "package-codec.cjs",
  "host-modules.json",
])
  await rm(join(tool, "dist", obsolete), { force: true });
await cp(join(tool, "src/build.mjs"), join(tool, "dist/build.mjs"));
await build({
  entryPoints: [join(packages, "plugin-sdk/src/index.ts")],
  outfile: join(tool, "dist/candidate-sdk.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "silent",
});
await cp(
  join(tool, "src/package-description.mjs"),
  join(tool, "dist/package-description.mjs"),
);
await build({
  entryPoints: [join(packages, "plugin-host/src/plugin-package.ts")],
  outfile: join(tool, "dist/package-parser.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "silent",
});
await cp(
  join(tool, "src/frontend-raw.mjs"),
  join(tool, "dist/frontend-raw.mjs"),
);
await cp(
  join(tool, "src/frontend-aliases.mjs"),
  join(tool, "dist/frontend-aliases.mjs"),
);
const declarations = (
  await readFile(join(root, "tools/plugin-build/build.d.mts"), "utf8")
)
  .replace(
    /\/\*\* Absolute path[^]*?export declare const repoRoot: string;\s*/,
    "",
  )
  .replace("discoverPlugins(root?: string)", "discoverPlugins(root: string)");
await writeFile(join(tool, "dist/build.d.mts"), declarations);
process.stdout.write(
  "Built contracts, plugin-sdk and plugin-build distribution packages.\n",
);

await cp(join(tool, "src/package.mjs"), join(tool, "dist/package.mjs"));
await cp(
  join(tool, "src/requirements.mjs"),
  join(tool, "dist/requirements.mjs"),
);

for (const file of [
  "development-dependencies.mjs",
  "dev.mjs",
  "dev-live.mjs",
  "dev-compile.mjs",
  "plugin-source-directory.mjs",
])
  await cp(join(tool, "src", file), join(tool, "dist", file));
await mkdir(join(root, "artifacts"), { recursive: true });
await writeFile(
  join(root, "artifacts/devkit-state.json"),
  JSON.stringify({ revision: Date.now() }),
);
// A fresh workspace install runs before these bin targets exist. Ask npm to
// create its platform-specific shims once the compiler distribution is ready.
const workspace = resolve(root, "../..");
const compilerPackage = JSON.parse(
  await readFile(join(tool, "package.json"), "utf8"),
);
if (
  Object.keys(compilerPackage.bin).some(
    (name) =>
      !existsSync(
        join(
          workspace,
          "node_modules/.bin",
          name + (process.platform === "win32" ? ".cmd" : ""),
        ),
      ),
  )
) {
  const npm =
    process.env.npm_execpath ??
    join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  execFileSync(
    process.execPath,
    [npm, "rebuild", compilerPackage.name, "--ignore-scripts"],
    {
      cwd: workspace,
      stdio: "inherit",
      windowsHide: true,
    },
  );
}
