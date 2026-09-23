import { defineConfig, configDefaults } from "vitest/config";
import { resolve } from "node:path";
import integration from "./integration-tests.json";
const enabled = process.env.MODERA_INTEGRATION === "1";
const root = process.env.MODERA_HOST_DIR;
if (enabled && !root)
  throw new Error("Integration tests require MODERA_HOST_DIR");
const host = (path: string) => resolve(root!, "core/packages", path);
export default defineConfig({
  resolve: {
    alias: enabled
      ? [
          { find: "@modera-host", replacement: host("") },
          {
            find: "@modera/plugin-host/testing",
            replacement: host("plugin-host/src/testing.ts"),
          },
          ...["agent-host", "plugin-host", "model-catalog", "kernel"].map(
            (name) => ({
              find: new RegExp("^@modera/" + name + "$"),
              replacement: host(name + "/src/index.ts"),
            }),
          ),
        ]
      : [],
  },
  test: {
    include: enabled ? integration : ["plugins/**/tests/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...(enabled ? [] : integration)],
  },
});
