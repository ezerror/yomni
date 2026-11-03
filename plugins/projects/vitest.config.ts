import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@anypal\/plugin-sdk\/(.*)$/,
        replacement: fileURLToPath(
          new URL("../../packages/plugin-sdk/src/$1", import.meta.url),
        ),
      },
    ],
  },
  test: { include: ["tests/**/*.test.ts"] },
});
