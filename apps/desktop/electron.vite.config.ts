import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import { mainWorkers } from "./build/main-workers";
import { sandboxPreloads } from "./build/sandbox-preloads";

const preloadEntries = {
  application: resolve("src/preload/application.ts"),
  "browser-page": resolve("src/preload/browser-page.ts"),
  "desktop-window": resolve("src/preload/desktop-window.ts"),
  "plugin-frontend": resolve("src/preload/plugin-frontend.ts"),
};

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
      },
    },
  },
  preload: {
    resolve: { alias: hostAliases },
    plugins: [
      externalizeDepsPlugin({ exclude: ["@anypal/ui"] }),
      sandboxPreloads(preloadEntries),
    ],
    build: {
      rollupOptions: {
        input: preloadEntries,
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
});
