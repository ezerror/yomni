import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@anypal\/plugin-sdk\/(.*)$/,
        replacement: fileURLToPath(
          new URL("../plugin-sdk/src/$1", import.meta.url),
        ),
      },
      {
        find: /^@anypal\/contracts$/,
        replacement: fileURLToPath(
          new URL("../contracts/src/index.ts", import.meta.url),
        ),
      },
      {
        find: /^@anypal\/contracts\/(.*)$/,
        replacement: fileURLToPath(
          new URL("../contracts/src/$1", import.meta.url),
        ),
      },
    ],
  },
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
});
