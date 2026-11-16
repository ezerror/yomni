import assert from "node:assert/strict";
import { EngineRuntime } from "../src/engine.ts";
import { defaultConfig } from "../src/types.ts";

// Opt-in end-to-end check with the local DeepSeek model and an isolated daemon.
const runtime = new EngineRuntime("yomni-memory-deepseek-quality", () => {});
try {
  await runtime.start({
    ...defaultConfig,
    provider: "ollama",
    configured: true,
    port: 19077,
    model: "deepseek-r1:8b",
  });
  assert.ok(runtime.engine, runtime.status);
  process.env.HINDSIGHT_TEST_URL = "http://127.0.0.1:19077";
  await import("./live.mjs");
} finally {
  await runtime.stop();
}
