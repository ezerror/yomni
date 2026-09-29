import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-host-error-"));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  expect(await page.evaluate(() => window.modera.runs.list())).toEqual({
    ok: true,
    value: [],
  });
  const failure = await page.evaluate(async () => {
    return window.modera.runs.enqueue({
      runId: "11111111-1111-4111-8111-111111111111",
      sessionId: "22222222-2222-4222-8222-222222222222",
      projectId: "default",
      content: "queued",
    });
  });
  expect(failure).toEqual({
    ok: false,
    error: {
      message: "无效的追加指令",
      code: "INVALID_STATE",
      source: "session-input-queue",
      retryable: false,
    },
  });
  console.log("PASS: typed host errors survive Electron IPC and contextBridge");
} finally {
  await app?.close();
}
