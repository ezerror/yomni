import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/terminal-links.parity.ts", "tests/terminal-paste.test.ts"],
  },
});
