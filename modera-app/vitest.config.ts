import { defineConfig, configDefaults } from "vitest/config";
import integration from "./core/tests/integration-tests.json";
const withPlugins = process.env.MODERA_INTEGRATION === "1";
if (
  withPlugins &&
  (!process.env.MODERA_PLUGINS_DIR || !process.env.MODERA_EXAMPLES_DIR)
)
  throw new Error(
    "Integration tests require MODERA_PLUGINS_DIR and MODERA_EXAMPLES_DIR",
  );
export default defineConfig({
  resolve: { dedupe: ["react", "react-dom"] },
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
      : ["core/tests/**/*.test.ts", "core/tests/**/*.test.mjs"],
    exclude: [
      ...configDefaults.exclude,
      ...(withPlugins
        ? []
        : integration.filter(
            (file) =>
              ![
                "core/tests/plugin-market.test.ts",
                "core/tests/plugin-directory.test.ts",
              ].includes(file),
          )),
    ],
  },
});
