import { fileURLToPath } from "node:url";
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export default {
  resolve: {
    alias: {
      "@anypal/plugin-sdk": at("../../../../../packages/plugin-sdk/src"),
      "@anypal/contracts": at("../../../../../packages/contracts/src"),
    },
  },
  test: {
    setupFiles: [
      at("./provider.setup.ts"),
      at("../../../../../plugins/filesystem/tests/host-files.setup.ts"),
    ],
    include: [
      at("../../../../../plugins/filesystem/tests/**/*.test.ts").replaceAll(
        "\\",
        "/",
      ),
      "tests/prepared-tools.test.ts",
      "tests/tool-images.test.ts",
      "tests/plugin-standalone.test.ts",
      "tests/plugin-localization-diff.test.ts",
      "tests/coding-tool-combination.test.ts",
      "tests/tool-registry.test.ts",
    ],
    fileParallelism: false,
    sequence: { setupFiles: "list" },
  },
};
