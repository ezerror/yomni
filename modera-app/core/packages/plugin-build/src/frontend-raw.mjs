import { readFile } from "node:fs/promises";

export function frontendRaw() {
  return {
    name: "plugin-frontend-raw",
    setup(builder) {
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
