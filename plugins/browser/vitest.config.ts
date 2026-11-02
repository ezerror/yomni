import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Node tests and Playwright scripts have their own runners.
    include: ["tests/**/*.test.ts"],
  },
});
