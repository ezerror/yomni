import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@anypal\/plugin-sdk\/user-accounts$/,
        replacement: fileURLToPath(
          new URL(
            "../../packages/plugin-sdk/src/user-accounts.ts",
            import.meta.url,
          ),
        ),
      },
      {
        find: /^@anypal\/contracts(?=\/|$)/,
        replacement: fileURLToPath(
          new URL("../../packages/contracts/src", import.meta.url),
        ),
      },
      {
        find: /^@anypal\/plugin-host$/,
        replacement: fileURLToPath(
          new URL("../../packages/plugin-host/src/index.ts", import.meta.url),
        ),
      },
    ],
  },
  test: { include: ["tests/**/*.test.ts"] },
});
