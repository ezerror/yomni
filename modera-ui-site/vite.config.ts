import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { catalog } from "@modera/ui/catalog";
import { fileURLToPath } from "node:url";
const registry = JSON.stringify(
  {
    version: "0.1.0",
    package: "@modera/ui",
    status: "local-candidate",
    components: catalog,
  },
  null,
  2,
);
const llms =
  "# Modera UI\n\nLocal React component library.\n\n- Components: /#/components\n- Sample: /#/sample\n- Catalog: /registry.json\n\nDo not import product runtime into UI. Tokens and public APIs are the customization boundary.\n";
export default defineConfig({
  optimizeDeps: { exclude: ["@modera/ui"] },
  plugins: [
    react(),
    {
      name: "ui-catalog",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === "/registry.json" || req.url === "/llms.txt") {
            res.setHeader(
              "Content-Type",
              req.url.endsWith(".json")
                ? "application/json"
                : "text/plain; charset=utf-8",
            );
            res.end(req.url.endsWith(".json") ? registry : llms);
          } else next();
        });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "registry.json",
          source: registry,
        });
        this.emitFile({ type: "asset", fileName: "llms.txt", source: llms });
      },
    },
  ],
  base: "./",
  server: {
    fs: {
      allow: [
        fileURLToPath(new URL("./", import.meta.url)),
        fileURLToPath(new URL("../modera-ui/", import.meta.url)),
        fileURLToPath(new URL("../../plugins/", import.meta.url)),
      ],
    },
  },
  resolve: {
    alias: [{ find: /^@pal\/ui(?=\/|$)/, replacement: "@modera/ui" }],
    dedupe: ["react", "react-dom", "@modera/ui"],
  },
});
