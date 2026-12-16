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

// Use the same draft owner and paste path as the composer. No clipboard
// access, filesystem image or external skill invocation is required.
async function addDeliveryContext(page, editor, prompt) {
  await expect.poll(() => page.evaluate((prompt) => {
    const links = globalThis.__yomniTrustedRenderer?.composerDraftLinks;
    for (const [account, link] of links ?? []) {
      const owner = link.current;
      if (!owner || owner.signal.aborted) continue;
      const prefix = "yomni.composer.account:" + encodeURIComponent(account) + ":";
      const stored = Object.keys(localStorage).find(key => key.startsWith(prefix + "yomni.composer.draft.v1:") &&
        JSON.parse(localStorage.getItem(key)).input === prompt);
      if (!stored) continue;
      const key = stored.slice(prefix.length);
      if (owner.readComposerDraft(key).input === prompt)
        return owner.updateComposerDraft(key, {
          input: prompt + " \uFFFC",
          skill: { id: "fixture.review", name: "review" },
        });
    }
    return false;
  }, prompt)).toBe(true);
  await expect(editor().locator('[data-composer-skill="fixture.review"]')).toBeVisible();
  await editor().evaluate(async element => {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#345da4";
    ctx.fillRect(0, 0, 48, 32);
    const image = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([image], "receipt-image.png", { type: image.type }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(page.locator(".composer .attachment-chip-image img")).toBeVisible();
}

async function checkDeliveryContext(page, prompt) {
  const row = page.locator("article.message-row").filter({ hasText: prompt });
  const thumbnail = row.locator(".message-attachment-images img");
  await expect(thumbnail).toHaveCount(1);
  await expect(thumbnail).toBeVisible();
  await expect.poll(() => thumbnail.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator(".composer .attachment-chip-image, .composer [data-composer-skill]")).toHaveCount(0);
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
  if (["prepare", "escape", "restore", "clear"].includes(action)) {
    const prepared = "Unsent draft " + action;
    const fault = action === "restore" || action === "clear"
      ? await page.evaluateHandle(({ original, clear }) => {
          const links = globalThis.__yomniTrustedRenderer?.composerDraftLinks;
          const owner = [...(links?.values() ?? [])].find((link) => link.current)?.current;
          const write = owner.updateComposerDraft;
          const state = { calls: 0 };
          owner.updateComposerDraft = (key, patch, revision) => {
            const matches = clear
              ? patch.input === "" && owner.readComposerDraft(key).input === original
              : patch.input === original && patch.attachments && patch.references;
            if (matches && !state.calls) {
              state.calls++;
              owner.updateComposerDraft = write;
              throw new Error("Synthetic draft failure");
            }
            return write(key, patch, revision);
          };
          return state;
        }, { original: prepared, clear: action === "clear" })
      : undefined;
    await editor().fill(prepared);
    await editor().press("Enter");
    if (action !== "clear") {
      await expect.poll(() => receipt(app)).toEqual({ count: 0, phase: "preparing" });
      await expect(page.locator(".composer .send-button:visible").last()).toHaveAttribute("aria-label", "Sending");
      if (action !== "prepare") await editor().press("Escape");
    }
    const getText = () =>
      editor().evaluate((element) => element instanceof HTMLTextAreaElement
        ? element.value : element.innerText.trim());
    if (fault) {
      await expect.poll(() => fault.evaluate((s) => s.calls), { timeout: 4000 }).toBe(1);
      await fault.dispose();
    }
    const expected = action === "restore" ? "" : prepared;
    await expect.poll(getText, { timeout: action === "prepare" ? 39000 : 4000 }).toBe(expected);
    const notice = page.getByText("Your message wasn’t sent. Check the draft and try again.");
    if (action === "prepare" || action === "clear") await expect(notice.first()).toBeVisible();
    else await expect(notice).toHaveCount(0);
    if (action === "restore") {
      await expect(page.getByText(/Couldn’t restore your draft/).first()).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Synthetic draft failure");
      await checkOne(prepared);
    } else {
      await expect(page.locator(".composer .send-button:visible").last()).toBeEnabled();
    }
    await shot("preparation-" + action);
    if (action !== "clear") {
      await app.evaluate(({ app }) => app.emit("test:release-preparation"));
      await expect.poll(() => receipt(app)).toEqual({ count: 0, phase: "prepared" });
    } else assert.deepEqual(await receipt(app), { count: 0, phase: "ready" });
    await expect.poll(getText).toBe(expected);
    assert.equal(deliveries.length, 0);
  }
  if (action === "refusal") {
    for (const attempt of [1, 2]) {
      const text = "A preflight refusal " + attempt;
      await editor().fill(text);
      await editor().press("Enter");
      if (attempt === 2) {
        await expect.poll(() => receipt(app)).toEqual({ count: 0, phase: "refusal-held" });
        await expect(page.getByText(/Couldn’t confirm delivery/).first()).toBeVisible({ timeout: 39000 });
        await checkOne(text);
        await app.evaluate(({ app }) => app.emit("test:release-refusal"));
      }
      await expect.poll(() => receipt(app)).toEqual({ count: 0, phase: "refused-" + attempt });
      await expect.poll(() => editor().evaluate((element) => element instanceof HTMLTextAreaElement
        ? element.value : element.innerText.trim())).toBe(text);
      await expect(page.locator("article.message-row").filter({ hasText: text })).toHaveCount(0);
      await expect(page.getByText(/Couldn’t confirm delivery/)).toHaveCount(0);
      await expect(page.getByText(/Select an available model to continue/).first()).toBeVisible();
      assert.equal(deliveries.length, 0);
      await shot("receipt-refused-" + attempt);
    }
    assert.equal(await app.evaluate(({ app }) => app.testRefusals), 2);
  }
  await editor().fill(prompt);
  if (action === "deadline") await addDeliveryContext(page, editor, prompt);
  await page.locator(".composer .send-button:visible").last().dblclick();
  const readInput = () => editor().evaluate((element) =>
    element instanceof HTMLTextAreaElement ? element.value : element.innerText.trim());
  const draft = "A different draft typed after the deadline";
  if (action === "deadline") {
    await expect.poll(() => receipt(app)).toEqual({ count: 1, phase: "in-flight" });
    await expect(page.getByText(/Couldn’t confirm delivery/).first()).toBeVisible({ timeout: 39000 });
    await checkOne(prompt);
    await checkDeliveryContext(page, prompt);
    const pending = await app.evaluate(({ app }) => app.testPendingContext);
    assert.equal(pending.attachments, 1);
    assert.equal(pending.skill, true);
    assert.ok(pending.model && pending.effort);
    await expect.poll(readInput).toBe("");
    await editor().fill(draft);
    await expect(page.locator(".composer .send-button:visible").last()).toBeEnabled();
    await expect(page.locator(".composer .send-button:visible").last()).not.toHaveAttribute("aria-label", "Sending");
    assert.equal(deliveries.length, 0);
    await shot("receipt-pending");
    await app.evaluate(({ app }) => app.emit("test:forward-start"));
  }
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
  if (action === "deadline") {
    await expect.poll(readInput).toBe(draft);
    await checkDeliveryContext(page, prompt);
    assert.equal(deliveries[0].images, 1);
    assert.equal(deliveries[0].skills, 1);
    await expect(page.getByText(/Couldn’t confirm delivery/)).toHaveCount(0);
  }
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
  if (action === "deadline") {
    await expect.poll(readInput).toBe(draft);
    await editor().fill("");
  }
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
    // older receipt must never confirm the new message. Esc after dispatch
    // must not assume that the caller prevented the start.
    await editor().fill(prompt);
    await editor().press("Enter");
    await expect.poll(() => receipt(app)).toEqual({ count: 2, phase: "stopping" });
    await editor().press("Escape");
    await expect(page.locator(".composer .send-button:visible").last()).toHaveAttribute("aria-label", "Sending");
    await app.evaluate(({ app }) => app.emit("test:release-stop"));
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
      .toBe("");
    await expect(page.locator("article.message-row").filter({ hasText: prompt })).toHaveCount(2);
    await checkOne(reply);
    await shot("receipt-not-forwarded");
    assert.equal(deliveries.length, 1);
    await editor().fill("");
  }
}
