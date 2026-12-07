import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/terminal-links.parity.ts",
      "tests/terminal-paste.test.ts",
      "tests/terminal-partial-escape-tail.test.ts",
      "tests/terminal-stream-position.test.ts",
    ],
  },
});
