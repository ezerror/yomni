import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { catalog } from "@modera/ui/catalog";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const guideNames = [
  "design",
  "architecture",
  "contributing",
  "component-template",
];
const guideRoot = new URL(
  "../modera-docs/docs/ui-library/guides/",
  import.meta.url,
);
const loadGuides = () =>
  Object.fromEntries(
    guideNames.map((name) => [
      name,
      readFileSync(new URL(`${name}.md`, guideRoot), "utf8"),
    ]),
  );
const guides = loadGuides();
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
let llms =
  "# Modera UI\n\nLocal 0.1.0 candidate. React 19. ESM. Not yet on npm.\nRead design and contribution guides before adding components.\n\n- Design: /#/guides/design\n- Boundaries: /#/guides/architecture\n- Contribution rules: /#/guides/contributing\n- New component template: /#/guides/component-template\n- Catalog: /registry.json\n- Search settings recipe: /#/recipes/search\n\nDo not import product runtime into UI. Tokens and public APIs are the customization boundary.\n";
llms += Object.keys(guides)
  .map((name) => `\n- Raw guide: /guides/${name}.md`)
  .join("");
export default defineConfig({
  plugins: [
    react(),
    {
      name: "ui-catalog",
      resolveId(id) {
        if (id === "virtual:modera-ui-guides") return "\0modera-ui-guides";
      },
      load(id) {
        if (id !== "\0modera-ui-guides") return;
        for (const name of guideNames)
          this.addWatchFile(fileURLToPath(new URL(`${name}.md`, guideRoot)));
        return `export default ${JSON.stringify(loadGuides())};`;
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const guideName = req.url?.match(/^\/guides\/([a-z-]+)\.md$/)?.[1];
          if (guideName && Object.hasOwn(guides, guideName)) {
            res.setHeader("Content-Type", "text/markdown; charset=utf-8");
            res.end(loadGuides()[guideName]);
            return;
          }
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
        for (const [name, content] of Object.entries(guides)) {
          this.emitFile({
            type: "asset",
            fileName: `guides/${name}.md`,
            source: content,
          });
        }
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
  resolve: { dedupe: ["react", "react-dom"] },
});
