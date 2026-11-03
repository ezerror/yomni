import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  resolve: { alias: [
    { find: /^@anypal\/plugin-sdk\/(.*)$/, replacement: fileURLToPath(new URL("../../packages/plugin-sdk/src/$1", import.meta.url)) },
  ] },
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"], maxWorkers: 2 },
});
