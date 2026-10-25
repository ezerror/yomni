import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { catalog } from "@anypal/ui/catalog";
import { fileURLToPath } from "node:url";
const registry = JSON.stringify(
  {
    version: "0.1.0",
    package: "@anypal/ui",
    status: "local-candidate",
    components: catalog,
  },
  null,
  2,
);
const llms =
  "# PAL UI\n\nLocal React component library.\n\n- Components: /#/components\n- Sample: /#/sample\n- Catalog: /registry.json\n\nDo not import product runtime into UI. Tokens and public APIs are the customization boundary.\n";
export default defineConfig({
  optimizeDeps: { exclude: ["@anypal/ui"] },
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
        // Shared packages and hoisted dependencies live in the same workspace.
        fileURLToPath(new URL("../../", import.meta.url)),
      ],
    },
  },
  resolve: {
    dedupe: ["react", "react-dom", "@anypal/ui"],
  },
});
