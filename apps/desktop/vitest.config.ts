import { defineConfig, configDefaults } from "vitest/config";
import integration from "./tests/integration-tests.json";
import { fileURLToPath } from "node:url";
const withPlugins =
  (process.env.YOMNI_INTEGRATION ?? process.env.PAL_INTEGRATION) === "1";
if (
  withPlugins &&
  (!(process.env.YOMNI_PLUGINS_DIR ?? process.env.PAL_PLUGINS_DIR) ||
    !(process.env.YOMNI_EXAMPLES_DIR ?? process.env.PAL_EXAMPLES_DIR))
)
  throw new Error(
    "Integration tests require YOMNI_PLUGINS_DIR and YOMNI_EXAMPLES_DIR",
  );
export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: [
      ...["contracts", "agent-host", "plugin-host"].map((name) => ({
        find: new RegExp(`^@yomni/${name}$`),
        replacement: fileURLToPath(
          new URL(`../../packages/${name}/src/index.ts`, import.meta.url),
        ),
      })),
      {
        find: /^@yomni\/ui(?=\/|$)/,
        replacement: fileURLToPath(
          new URL("../../packages/ui/dist", import.meta.url),
        ),
      },
    ],
  },
  test: {
    // Process UI dependencies through Vite so linked packages share the host React.
    server: {
      deps: {
        inline: [
          "@phosphor-icons/react",
          "@radix-ui/react-slot",
          "motion",
          "framer-motion",
        ],
      },
    },
    // Bound process and disk contention when Git and archive fixtures run together.
    maxWorkers: 4,
    // Integration files build shared first-party dist/ directories in place.
    fileParallelism: !withPlugins,
    include: withPlugins
      ? integration
      : ["tests/**/*.test.ts", "tests/**/*.test.mjs"],
    exclude: [
      ...configDefaults.exclude,
      ...(withPlugins
        ? []
        : integration.filter(
            (file) =>
              ![
                "tests/plugin-market.test.ts",
                "tests/plugin-directory.test.ts",
              ].includes(file),
          )),
    ],
  },
});
