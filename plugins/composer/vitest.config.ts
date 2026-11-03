import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { alias: [
    { find: /^@anypal\/plugin-sdk\/composer-ui$/, replacement: fileURLToPath(new URL("../../packages/plugin-sdk/src/composer-ui.ts", import.meta.url)) },
  ] },
  test: { include: ["tests/**/*.test.ts"], maxWorkers: 2 },
});
