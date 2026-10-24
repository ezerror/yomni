import { app } from "electron";

// Isolate desktop acceptance data before importing the production entry point.
if (!process.env.PAL_TEST_DATA)
  throw new Error("Missing isolated test data directory");
app.setPath("userData", process.env.PAL_TEST_DATA);
await import("../../out/main/index.js");
