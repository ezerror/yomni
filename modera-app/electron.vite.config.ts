import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { mainWorkers } from "./core/build/main-workers";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["effect"] }), mainWorkers()],
    build: {
      rollupOptions: {
        external: ["@vscode/ripgrep"],
        input: resolve("core/apps/desktop/src/main/index.ts"),
        output: {
          // The entry and bundled libraries use Node's CJS globals. Dynamic
          // chunks retain electron-vite's normal per-chunk compatibility shim.
          banner: (chunk) =>
            chunk.isEntry
              ? `// -- CommonJS Shims --
import __cjs_mod__ from 'node:module';
const __filename = import.meta.filename;
const __dirname = import.meta.dirname;
const require = __cjs_mod__.createRequire(import.meta.url);
`
              : "",
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ["@modera/ui"] })],
    build: {
      rollupOptions: {
        input: {
          index: resolve("core/apps/desktop/src/preload/index.ts"),
          "browser-page": resolve(
            "core/apps/desktop/src/preload/browser-page.ts",
          ),
          "desktop-window": resolve(
            "core/apps/desktop/src/preload/desktop-window.ts",
          ),
          "plugin-frontend": resolve(
            "core/apps/desktop/src/preload/plugin-frontend.ts",
          ),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root: resolve("core/apps/desktop/src/renderer"),
    server: { fs: { allow: [resolve(".."), resolve("node_modules")] } },
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: {
        "@desktop": resolve("core/apps/desktop/src/renderer"),
      },
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve("core/apps/desktop/src/renderer/index.html"),
          menu: resolve("core/apps/desktop/src/renderer/menu.html"),
        },
      },
    },
  },
});
