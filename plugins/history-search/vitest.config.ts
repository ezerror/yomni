import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: {
    alias: [
      {
        find: /^@anypal\/contracts$/,
        replacement: fileURLToPath(
          new URL("../../packages/contracts/src/index.ts", import.meta.url),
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
