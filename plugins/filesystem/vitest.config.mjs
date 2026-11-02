export default {
  test: {
    // These suites use only the plugin and public types; no desktop test provider.
    include: [
      "tests/change-events.test.ts",
      "tests/stream-preview.test.ts",
      "tests/byte-service.test.ts",
    ],
  },
};
