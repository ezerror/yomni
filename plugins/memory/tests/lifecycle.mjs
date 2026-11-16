import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { EngineRuntime, bankId } from "../src/engine.ts";
import { defaultConfig } from "../src/types.ts";

// Real upstream daemon lifecycle; uses its own profile, port and empty test bank.
const runtime = new EngineRuntime("yomni-memory-lifecycle-verification", () =>
  console.log(runtime.status),
);
const config = { ...defaultConfig, provider: "ollama", configured: true, port: 19078 };
const project = "yomni-memory-lifecycle-bank";
try {
  await runtime.start(config);
  assert.ok(runtime.engine, runtime.status);
  await runtime.engine.client.createBank(bankId(project), {
    retainMission: "lifecycle-persistence-check",
  });
  await runtime.stop();
  await runtime.start(config);
  assert.ok(runtime.engine, runtime.status);
  const result = await runtime.engine.client.getBankConfig(bankId(project));
  assert.ok(JSON.stringify(result).includes("lifecycle-persistence-check"));
  await runtime.engine.client.deleteBank(bankId(project));
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/lifecycle-report.json",
    JSON.stringify(
      {
        localStart: true,
        localStop: true,
        persistedAcrossDaemonRestart: true,
        port: config.port,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: plugin starts/stops the real engine; bank configuration survives daemon restart",
  );
} finally {
  await runtime.stop();
}
