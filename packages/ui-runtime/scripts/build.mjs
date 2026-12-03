import { build } from "esbuild";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
await mkdir(join(root, "dist"), { recursive: true });
await cp(join(root, "src/theme/backgrounds"), join(root, "dist/backgrounds"), { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: [
    "src/index.ts",
    "src/theme.ts",
    "src/preference-storage.ts",
    "src/latest-refresh.ts",
  ],
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  tsconfigRaw: { compilerOptions: { jsx: "react-jsx" } },
  splitting: true,
  packages: "external",
  metafile: true,
  plugins: [
    {
      name: "inline-styles",
      setup(builder) {
        builder.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
          path: args.path.startsWith(".")
            ? resolve(args.resolveDir, args.path.slice(0, -7))
            : require.resolve(args.path.slice(0, -7)),
          namespace: "inline-style",
        }));
        builder.onLoad(
          { filter: /.*/, namespace: "inline-style" },
          async (args) => ({
            contents: `export default ${JSON.stringify(await readFile(args.path, "utf8"))};`,
            loader: "js",
            resolveDir: dirname(args.path),
          }),
        );
      },
    },
  ],
});
const exports = Object.fromEntries(
  Object.entries(result.metafile.outputs)
    .filter(([, output]) => output.entryPoint)
    .map(([path, output]) => [
      path.replace(/^dist\//, "").replace(/\.js$/, ""),
      output.exports,
    ]),
);
await writeFile(
  join(root, "dist/exports.json"),
  `${JSON.stringify(exports, null, 2)}\n`,
);
