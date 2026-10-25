import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { mainWorkers } from "./build/main-workers";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["effect"] }), mainWorkers()],
    build: {
      rollupOptions: {
        external: ["@vscode/ripgrep"],
        input: resolve("src/main/index.ts"),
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
    plugins: [externalizeDepsPlugin({ exclude: ["@anypal/ui"] })],
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/preload/index.ts"),
          "browser-page": resolve("src/preload/browser-page.ts"),
          "desktop-window": resolve("src/preload/desktop-window.ts"),
          "plugin-frontend": resolve("src/preload/plugin-frontend.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root: resolve("src/renderer"),
    server: {
      fs: { allow: [resolve("../.."), resolve("../../node_modules")] },
    },
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: {
        "@desktop": resolve("src/renderer"),
      },
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          menu: resolve("src/renderer/menu.html"),
        },
      },
    },
  },
});
