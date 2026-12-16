import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect as baseExpect } from "@playwright/test";
import { workbenchPage } from "./native-services.mjs";

const expect = baseExpect.configure({ timeout: 16000 });
const receipt = (app) => app.evaluate(({ app }) => app.testRunReceipt);

// Simulate a second launch event, then a renderer being destroyed while
// another launch reaches the same desktop host. This runs the real window
// lifecycle without letting two application processes write to one profile.
async function replaceWindow(app, page) {
  const primary = await app.browserWindow(page);
  const id = await primary.evaluate((win) => win.id);
  const reused = await app.evaluate(({ app, BrowserWindow }, id) => {
    const first = BrowserWindow.fromId(id);
    const entry = first.webContents.getURL().split(/[?#]/)[0];
    const activate = () =>
      app.emit("second-instance", {}, process.argv, process.cwd());
    activate();
    const ids = BrowserWindow.getAllWindows()
      .filter((win) => win.webContents.getURL().split(/[?#]/)[0] === entry)
      .map((win) => win.id);
    first.once("closed", activate);
    first.destroy();
    return ids;
  }, id);
  assert.deepEqual(reused, [id]);
  await expect.poll(() => page.isClosed()).toBe(true);
  const next = await workbenchPage(app);
  const handle = await app.browserWindow(next);
  const second = await handle.evaluate((win) => win.id);
  assert.notEqual(second, id);
  console.log("window replacement", id, second);
  return next;
}

export async function verifyStartDelivery({
  app,
  page,
  action,
  sendNext,
  setPage,
  activate,
  acceptSession,
  prompt,
  reply,
  editor,
  shot,
  deliveries,
}) {
  const checkOne = async (text) => {
    // A new conversation can also use the first input as the sidebar title.
    await expect(
      page.locator("article.message-row").filter({ hasText: text }),
    ).toHaveCount(1);
  };
  await app.evaluate(({ app }, mode) => {
    app.testRunScenario = mode;
  }, action);
  await editor().fill(prompt);
  await page.locator(".composer .send-button:visible").last().dblclick();
  await expect.poll(() => deliveries.length).toBe(1);
  await expect
    .poll(() => receipt(app))
    .toEqual({ count: 1, phase: action === "early" ? "released" : "held" });
  await checkOne(reply);
  await checkOne(prompt);
  const { id, root, sessionId } = await app.evaluate(({ app }) => ({
    id: app.testSubmissionId,
    sessionId: app.testSessionId,
    root: process.env.YOMNI_TEST_DATA,
  }));
  acceptSession(sessionId);
  assert.match(id, /^[a-f0-9-]{36}$/);
  const dir = join(
    root,
    "data",
    "plugins",
    "storage",
    "yomni.run-state",
    "state",
  );
  await expect
    .poll(async () => {
      const state = JSON.parse(
        await readFile(join(dir, sessionId + ".state.json"), "utf8"),
      );
      return state.data.run;
    })
    .toMatchObject({ submissionId: id, status: "completed" });
  if (action !== "early") await shot("receipt-held");
  if (action === "reopen") {
    page = await replaceWindow(app, page);
    setPage(page);
    await activate();
    await checkOne(prompt);
    await checkOne(reply);
  }
  // The first turn has finished. A delayed failure must not restore its draft
  // or stop the following turn once the journal confirmed the first launch.
  if (action === "late") await sendNext();
  const accepted = action === "late" ? 2 : 1;
  if (action !== "early")
    await app.evaluate(
      ({ app }, action) => app.emit("test:release-receipt", action),
      action,
    );
  await expect
    .poll(() => receipt(app))
    .toEqual({ count: accepted, phase: "released" });
  await expect(
    page.locator(".composer .send-button:visible").last(),
  ).not.toHaveAttribute("aria-label", "Sending");
  await shot("receipt-released");
  await checkOne(prompt);
  await checkOne(reply);
  assert.equal(deliveries.length, accepted);
  if (action === "late")
    await expect(
      page.locator(".composer .send-button:visible").last(),
    ).toHaveAttribute("aria-label", "Stop");
  await expect
    .poll(() =>
      editor().evaluate((element) =>
        element instanceof HTMLTextAreaElement
          ? element.value
          : element.innerText.trim(),
      ),
    )
    .toBe("");
  const raw = /RemoteHostError|Test delivery closed|plugins:slot-call/;
  await expect(page.locator("body")).not.toContainText(raw);
  await expect(page.locator("body")).not.toContainText(
    "Couldn’t confirm delivery",
  );
  if (action === "repeat") {
    // Same content and originating session, but a fresh submission ID. An
    // older receipt must never hide a new message the transport refused.
    await editor().fill(prompt);
    await editor().press("Enter");
    await expect
      .poll(() => receipt(app))
      .toEqual({ count: 2, phase: "released" });
    await expect(page.locator("body")).toContainText(
      "Couldn’t confirm delivery",
    );
    await expect(page.locator("body")).not.toContainText(raw);
    await expect
      .poll(() =>
        editor().evaluate((element) =>
          element instanceof HTMLTextAreaElement
            ? element.value
            : element.innerText.trim(),
        ),
      )
      .toBe(prompt);
    await checkOne(reply);
    await shot("receipt-not-forwarded");
    assert.equal(deliveries.length, 1);
    await editor().fill("");
  }
}
