import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-delete-recovery-"));
const id = randomUUID(),
  runId = randomUUID(),
  now = new Date().toISOString();
const message = (id, role, content) => ({ id, role, content, createdAt: now });
const value = {
  id,
  projectId: "default",
  title: "删除恢复测试",
  createdAt: now,
  updatedAt: now,
  messages: [
    message("old", "user", "旧问题"),
    message("answer", "assistant", "旧答案"),
    message("latest", "user", "中断的问题"),
  ],
  run: {
    version: 1,
    runId,
    status: "paused",
    phase: "tool",
    startedAt: now,
    updatedAt: now,
  },
  toolExecution: {
    version: 1,
    runId,
    assistant: {
      ...message("calls", "assistant", ""),
      toolCalls: [
        { id: "unknown", name: "test_write", input: {} },
        { id: "pending", name: "test_read", input: {} },
      ],
    },
    dispatched: ["unknown"],
    results: [],
  },
};
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
await writeFile(join(data, "sessions", "index.json"), JSON.stringify([value]));
await writeFile(
  join(data, "sessions", "conversations", `${id}.json`),
  JSON.stringify(value),
);
let app;
try {
  // No model, Agent or tools are configured: recovery must be a storage-only operation.
  await mkdir(join(data, "plugins"));
  const env = {
    ...process.env,
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await app.firstWindow();
  await page
    .locator("button.conversation")
    .filter({ hasText: "删除恢复测试" })
    .first()
    .click();
  const missing = await page.evaluate(
    (id) =>
      window.modera.conversations.previewMessageDeletion(
        id,
        "default",
        "missing",
      ),
    id,
  );
  expect(missing).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "message-deletion" },
  });
  const missingConversation = await page.evaluate(
    (missingId) =>
      window.modera.conversations.previewMessageDeletion(
        missingId,
        "default",
        "old",
      ),
    randomUUID(),
  );
  expect(missingConversation).toMatchObject({
    ok: false,
    error: { code: "NOT_FOUND", source: "message-deletion" },
  });
  const reviewed = await page.evaluate(
    (id) =>
      window.modera.conversations.previewMessageDeletion(id, "default", "old"),
    id,
  );
  expect(reviewed).toMatchObject({
    ok: true,
    value: { revision: expect.any(String) },
  });
  const stale = await page.evaluate(
    (id) =>
      window.modera.conversations.deleteMessageTurn(
        id,
        "default",
        "old",
        "0".repeat(64),
      ),
    id,
  );
  expect(stale).toMatchObject({
    ok: false,
    error: { code: "CONFLICT", source: "message-deletion-revision" },
  });
  const old = page.locator(".message-row.user").filter({ hasText: "旧问题" });
  await page.evaluate(async (id) => {
    const preview = await window.modera.conversations.previewMessageDeletion(
      id,
      "default",
      "old",
    );
    if (!preview.ok) throw new Error(preview.error.message);
    const result = await window.modera.conversations.deleteMessageTurn(
      id,
      "default",
      "old",
      preview.value.revision,
    );
    if (!result.ok) throw new Error(result.error.message);
    window.dispatchEvent(new Event("modera:conversations-changed"));
  }, id);
  await expect(old).toHaveCount(0);
  const saved = await page.evaluate(
    (id) => window.modera.conversations.get(id).then((result) => result.value),
    id,
  );
  expect(saved.toolExecution).toBeUndefined();
  expect(saved.messages.map((item) => item.role)).toEqual([
    "user",
    "assistant",
    "tool",
    "tool",
  ]);
  expect(saved.messages[2].content).toContain("EXECUTION_UNKNOWN");
  expect(saved.messages[3].content).toContain("EXECUTION_NOT_STARTED");
  await page.evaluate(async (id) => {
    const preview = await window.modera.conversations.previewMessageDeletion(
      id,
      "default",
      "latest",
    );
    if (!preview.ok || preview.value.messageIds.length !== 4)
      throw new Error("Unexpected last-turn preview");
    const result = await window.modera.conversations.deleteMessageTurn(
      id,
      "default",
      "latest",
      preview.value.revision,
    );
    if (!result.ok) throw new Error(result.error.message);
    window.dispatchEvent(new Event("modera:conversations-changed"));
  }, id);
  await expect(page.locator(".message-row")).toHaveCount(0);
  expect(
    (
      await page.evaluate(
        (id) =>
          window.modera.conversations.get(id).then((result) => result.value),
        id,
      )
    ).messages,
  ).toEqual([]);
  console.log(
    "PASS: interrupted tool deletion preserves other turns' recovery records without execution",
    data,
  );
} catch (error) {
  console.error(
    data,
    await (await app?.firstWindow())?.locator("body").innerText(),
  );
  throw error;
} finally {
  await app?.close();
}
