import { readFile } from "node:fs/promises";
import { build } from "esbuild";

export function frontendRaw(moduleAliases) {
  return {
    name: "plugin-frontend-raw",
    setup(builder) {
      builder.onResolve({ filter: /\?worker&inline$/ }, async (args) => {
        const result = await builder.resolve(args.path.slice(0, -14), {
          importer: args.importer, resolveDir: args.resolveDir, kind: args.kind,
        });
        return result.errors.length ? { errors: result.errors } : { path: result.path, namespace: "plugin-inline-worker" };
      });
      builder.onLoad({ filter: /.*/, namespace: "plugin-inline-worker" }, async (args) => {
        const worker = await build({
          entryPoints: [args.path], bundle: true, write: false, format: "esm",
          // The nested worker build inherits only the plugin's own module
          // substitutions. Never forward DOM or shared renderer bindings.
          plugins: moduleAliases ? [moduleAliases] : [],
          platform: "browser", conditions: ["worker"], target: "es2022", minify: true, metafile: true,
          define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
        });
        return {
          contents: `export default class InlineWorker extends Worker { constructor(options) { const url = URL.createObjectURL(new Blob([${JSON.stringify(worker.outputFiles[0].text)}], {type:"text/javascript"})); try { super(url, {...options, type:"module"}); } finally { URL.revokeObjectURL(url); } } }`,
          loader: "js", watchFiles: Object.keys(worker.metafile.inputs),
        };
      });
      builder.onResolve({ filter: /\?raw$/ }, async (args) => {
        const result = await builder.resolve(args.path.slice(0, -4), {
          importer: args.importer,
          resolveDir: args.resolveDir,
          kind: args.kind,
        });
        if (result.errors.length) return { errors: result.errors };
        if (result.external)
          return {
            errors: [{ text: "Raw imports must resolve to bundled files" }],
          };
        return { path: result.path, namespace: "plugin-raw" };
      });
      builder.onLoad(
        { filter: /.*/, namespace: "plugin-raw" },
        async (args) => ({
          contents: await readFile(args.path, "utf8"),
          loader: "text",
          watchFiles: [args.path],
        }),
      );
    },
  };
}
