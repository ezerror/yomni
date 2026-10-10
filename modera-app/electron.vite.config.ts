import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
const runtimeExternal = [
  "node-pty",
  "better-sqlite3",
  "@vscode/ripgrep",
  "pdfjs-dist",
  "esbuild",
];
const bundleDependencies = Object.keys(
  JSON.parse(readFileSync("package.json", "utf8")).dependencies,
).filter((name) => !runtimeExternal.includes(name));
import { mainWorkers } from "./core/build/main-workers";

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({ exclude: bundleDependencies }),
      mainWorkers(),
    ],
    build: {
      rollupOptions: {
        external: ["@vscode/ripgrep"],
        input: resolve("core/apps/desktop/src/main/index.ts"),
        output: {
          banner: (chunk) =>
            chunk.isEntry ? "const __dirname = import.meta.dirname;" : "",
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: bundleDependencies })],
    build: {
      rollupOptions: {
        input: {
          index: resolve("core/apps/desktop/src/preload/index.ts"),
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
        input: resolve("core/apps/desktop/src/renderer/index.html"),
      },
    },
  },
});
