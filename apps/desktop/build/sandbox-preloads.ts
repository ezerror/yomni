import { relative, resolve } from "node:path";
import { build } from "esbuild";
import type { Plugin, ResolvedConfig } from "vite";

/** Electron's sandbox preloadRequire cannot load sibling CJS chunks. Every entry is one bundle. */
export function sandboxPreloads(
  entries: Readonly<Record<string, string>>,
): Plugin {
  let config: ResolvedConfig;
  return {
    name: "standalone-sandbox-preloads",
    enforce: "post",
    configResolved(value) {
      config = value;
    },
    async generateBundle(options, bundle) {
      const outdir = resolve(options.dir ?? config.build.outDir);
      const result = await build({
        entryPoints: { ...entries },
        outdir,
        outExtension: { ".js": ".cjs" },
        bundle: true,
        splitting: false,
        write: false,
        platform: "browser",
        format: "cjs",
        target:
          config.build.target === false
            ? "esnext"
            : (config.build.target ?? "esnext"),
        external: ["electron"],
        tsconfig: resolve(config.root, "tsconfig.json"),
        sourcemap:
          config.build.sourcemap === "hidden"
            ? "external"
            : config.build.sourcemap,
        define: {
          "process.env.NODE_ENV": JSON.stringify(
            config.mode === "development" ? "development" : "production",
          ),
        },
      });
      // Rollup still owns the shared source/watch graph; only its split JS output is replaced.
      for (const [name, output] of Object.entries(bundle))
        if (
          output.type === "chunk" ||
          name.endsWith(".js.map") ||
          name.endsWith(".cjs.map")
        )
          delete bundle[name];
      if (!result.outputFiles)
        throw new Error("Sandbox preload build produced no files");
      for (const output of result.outputFiles)
        this.emitFile({
          type: "asset",
          fileName: relative(outdir, output.path).replaceAll("\\", "/"),
          source: output.contents,
        });
    },
  };
}
