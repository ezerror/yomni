import { createRequire } from "node:module";
import { build } from "esbuild";

/** Match the shared CSS text supplied by the desktop to trusted renderers. */
export const hostStyles = {
  name: "host-styles-fixture",
  setup(builder) {
    builder.onResolve({ filter: /^@yomni\/ui\/host-styles\.css$/ }, (args) => ({
      path: createRequire(args.resolveDir + "/package.json").resolve(args.path),
      namespace: "host-css",
    }));
    builder.onLoad({ filter: /.*/, namespace: "host-css" }, async ({ path }) => {
      const css = await build({
        entryPoints: [path],
        bundle: true,
        write: false,
        loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
      });
      return { loader: "text", contents: css.outputFiles[0].contents };
    });
  },
};
