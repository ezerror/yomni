import { resolve } from "node:path";
import { createRequire } from "node:module";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import { mainWorkers } from "./build/main-workers";

const hostAliases = [
  "contracts",
  "agent-host",
  "plugin-host",
  "plugin-sdk",
].flatMap((name) => [
  {
    find: new RegExp(`^@anypal/${name}$`),
    replacement: resolve(`../../packages/${name}/src/index.ts`),
  },
  {
    find: new RegExp(`^@anypal/${name}/(.+)$`),
    replacement: resolve(`../../packages/${name}/src/$1`),
  },
]);
export default defineConfig({
  main: {
    resolve: { alias: hostAliases },
    plugins: [
      externalizeDepsPlugin({
        exclude: [
          "effect",
          "@anypal/contracts",
          "@anypal/agent-host",
          "@anypal/plugin-host",
        ],
      }),
      mainWorkers(),
    ],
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
    resolve: { alias: hostAliases },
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
      // Prepare the common shell while Electron starts; optional pages stay lazy.
      warmup: { clientFiles: ["./src/main.tsx", "./src/app/App.tsx"] },
      fs: { allow: [resolve("../.."), resolve("../../node_modules")] },
    },
    resolve: {
      dedupe: ["react", "react-dom"],
      alias: [
        { find: "@desktop", replacement: resolve("src/renderer") },
        // Shared node_modules can point at another checkout. Keep UI modules
        // and ?raw styles inside this server's allowed workspace paths.
        {
          find: /^@anypal\/ui(?=\/|$)/,
          replacement: resolve("../../packages/ui/dist"),
        },
        // Its browser export uses document.createElement, which is unavailable
        // in a real Worker. The default export is the equivalent pure decoder.
        {
          find: "decode-named-character-reference",
          replacement: createRequire(import.meta.url).resolve(
            "decode-named-character-reference",
          ),
        },
        // Resolve this in development too: worker.plugins only participates in
        // production worker bundling, while the browser export uses DOMParser.
        {
          find: "hast-util-from-html-isomorphic",
          replacement: createRequire(import.meta.url).resolve(
            "hast-util-from-html-isomorphic",
          ),
        },
      ],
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
