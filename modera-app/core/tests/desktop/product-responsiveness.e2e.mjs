import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
const data = await mkdtemp(join(tmpdir(), "modera-responsiveness-"));
await mkdir(join(data, "sessions/conversations"), { recursive: true });
const id = randomUUID(),
  now = new Date().toISOString();
const summary = {
  id,
  projectId: "default",
  title: "Responsiveness fixture",
  updatedAt: now,
};
const messages = Array.from({ length: 100 }, (_, index) => [
  {
    id: `u-${index}`,
    role: "user",
    content: `Question ${index}`,
    createdAt: now,
  },
  {
    id: `a-${index}`,
    role: "assistant",
    content: "A settled historical answer. ".repeat(100),
    createdAt: now,
    phase: "final_answer",
  },
]).flat();
await writeFile(
  join(data, "sessions/conversations", `${id}.json`),
  JSON.stringify({ ...summary, createdAt: now, messages }),
);
let app;
try {
  const startup = performance.now();
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_DATA_DIR: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  await page.addInitScript(() => {
    window.__commits = 0;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: () => {
        window.__commits++;
      },
      onCommitFiberUnmount: () => {},
    };
  });
  await page.evaluate(async () => {
    await window.modera.models.saveProfile({
      name: "Performance fixture",
      protocol: "openai-chat",
      baseUrl: "https://example.test/v1",
      defaultModel: "test",
      models: ["test"],
    });
  });
  await page.reload();
  await page
    .locator("button.conversation")
    .filter({ hasText: summary.title })
    .click();
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await expect(input).toBeEditable();
  const readyMs = Math.round(performance.now() - startup);
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("runs:start");
    ipcMain.handle("runs:start", async () => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      return {
        ok: false,
        error: {
          code: "FIXTURE_REJECTION",
          message: "Fixture rejected startup",
        },
      };
    });
  });
  await input.fill("Responsiveness probe");
  await page.evaluate(() => {
    window.__submittedAt = 0;
    window.__feedbackAt = 0;
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") window.__submittedAt = performance.now();
      },
      { capture: true, once: true },
    );
    const observer = new MutationObserver(() => {
      if (
        window.__submittedAt &&
        !window.__feedbackAt &&
        (document.querySelector('[aria-label="正在发送"]') ||
          document.querySelector('[data-message-id^="sending:"]'))
      )
        window.__feedbackAt = performance.now();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    window.__feedbackObserver = observer;
  });
  await input.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "Fixture rejected startup" }),
  ).toBeVisible();
  await expect(input).toHaveValue("Responsiveness probe");
  const feedbackMs = await page.evaluate(() => {
    window.__feedbackObserver.disconnect();
    return window.__feedbackAt
      ? Math.round(window.__feedbackAt - window.__submittedAt)
      : null;
  });
  await expect(page.locator('[data-message-id^="sending:"]')).toHaveCount(0);
  await page.evaluate(() => {
    window.__commits = 0;
  });
  await app.evaluate(async ({ BrowserWindow }, sessionId) => {
    const window = BrowserWindow.getAllWindows()[0],
      runId = "performance-run";
    window.webContents.send("runs:event", {
      type: "run.started",
      sessionId,
      runId,
    });
    for (let i = 0; i < 250; i++) {
      window.webContents.send("runs:event", {
        type: "model.text.delta",
        sessionId,
        runId,
        delta: "token ",
      });
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  }, id);
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".message-content")].some((node) =>
      node.textContent.includes("token ".repeat(250).trim()),
    ),
  );
  const commits = await page.evaluate(() => window.__commits);
  if (process.env.PERFORMANCE_ASSERT === "1") {
    if (feedbackMs === null || feedbackMs > 250)
      throw Error(`Slow feedback: ${feedbackMs}`);
    if (commits > 200) throw Error(`Excess commits: ${commits}`);
  }
  console.log(
    JSON.stringify({
      readyMs,
      feedbackMs,
      streamEvents: 250,
      reactCommits: commits,
      data,
    }),
  );
} finally {
  await app?.close();
}

