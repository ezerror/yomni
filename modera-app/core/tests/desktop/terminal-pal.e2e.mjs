import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "pal-terminal-"));
const roots = [join(data, "a"), join(data, "b")];
const records = ["default", "second"].map((projectId, index) => ({
  id: randomUUID(),
  projectId,
  title: `Saved ${index}`,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
}));
await mkdir(join(data, "sessions/conversations"), { recursive: true });
for (const [index, root] of roots.entries()) {
  await mkdir(join(root, "nested"), { recursive: true });
  await writeFile(join(root, index ? "b-zero.txt" : "a-zero.txt"), "");
}
await writeFile(join(roots[0], "nested/empty.txt"), "");
await writeFile(join(roots[0], "full.txt"), "content");
await mkdir(join(roots[0], "node_modules"));
await writeFile(join(roots[0], "node_modules/ignored.txt"), "");
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: records.map((record, index) => ({
      id: record.projectId,
      name: index ? "Second" : "First",
      source: "local",
      path: roots[index],
    })),
  }),
);
for (const record of records)
  await writeFile(
    join(data, "sessions/conversations", record.id + ".json"),
    JSON.stringify(record),
  );
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify(records.map(({ messages, createdAt, ...summary }) => summary)),
);
let app,
  logs = "";
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  app.process().stdout.on("data", (bytes) => {
    logs += bytes;
  });
  app.process().stderr.on("data", (bytes) => {
    logs += bytes;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () =>
        window.modera.userAccounts &&
        (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.locator(".account-login").waitFor();
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "empty-fixture",
          displayName: "Empty fixture",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      () =>
        app
          .windows()
          .filter((window) => window.url().endsWith("/renderer/index.html"))
          .length,
    )
    .toBeGreaterThan(0);
  page = app
    .windows()
    .find((window) => window.url().endsWith("/renderer/index.html"));
  page.setDefaultTimeout(15000);
  await page.locator(".workspace").waitFor();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved 0" })
    .first()
    .click();
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.terminal",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.locator(".panel-toggle").click();
  await page.getByRole("button", { name: /^(终端|Terminal)/ }).click();
  const guestFor = (sessionId) =>
    app.evaluate(async ({ webContents }, sessionId) => {
      for (const item of webContents.getAllWebContents()) {
        if (!item.getURL().startsWith("df-plugin-ui://")) continue;
        try {
          if (
            await item.executeJavaScript(
              `document.querySelector('.xterm') && window.palPlugin.snapshot().then(s=>s.view.data.binding?.sessionId===${JSON.stringify(sessionId)})`,
            )
          )
            return item.id;
        } catch {}
      }
    }, sessionId);
  await expect.poll(() => guestFor(records[0].id)).toBeTruthy();
  let id = await guestFor(records[0].id);
  const guest = (source) =>
    app.evaluate(
      ({ webContents }, { id, source }) =>
        webContents.fromId(id).executeJavaScript(source),
      { id, source },
    );
  const call = (name, input) =>
    guest(
      `window.palPlugin.commands.execute(${JSON.stringify("pal.terminal." + name)},${JSON.stringify(input)})`,
    );
  const snapshot = await guest("window.palPlugin.snapshot()");
  const a = snapshot.view.data.tabId;
  await guest("window.palPlugin.terminal.attach()");
  if (process.platform === "win32") {
    try {
      await expect
        .poll(async () => (await call("read", { tabId: a })).text, {
          timeout: 12000,
        })
        .toContain("Windows PowerShell");
      await expect
        .poll(async () => (await call("read", { tabId: a })).text)
        .toContain("PS ");
    } catch (error) {
      console.log(
        "Initial PTY snapshot",
        JSON.stringify(await call("read", { tabId: a })),
      );
      throw error;
    }
  }
  const initialImage = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    id,
  );
  const initialImagePath = resolve(
    "artifacts/desktop/terminal-pal-initial.png",
  );
  await mkdir(resolve("artifacts/desktop"), { recursive: true });
  await writeFile(initialImagePath, Buffer.from(initialImage, "base64"));
  console.log("Initial terminal screenshot:", initialImagePath);
  const original = await call("read", { tabId: a });
  assert.equal(original.cwd, roots[0]);
  assert.equal(original.alive, true);
  assert.equal(snapshot.view.title, "终端");
  assert.equal(snapshot.view.data.binding.projectId, "default");
  assert.equal(await guest("document.querySelector('.terminal-binding') === null"), true);
  await call("input", { tabId: a, data: "echo PAL_A_PROCESS\r" });
  await expect
    .poll(async () => (await call("read", { tabId: a })).raw)
    .toContain("PAL_A_PROCESS");
  await call("resize", { tabId: a, cols: 111, rows: 31 });
  assert.equal((await call("read", { tabId: a })).cols, 111);
  const first = id;
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved 1" })
    .first()
    .click();
  assert.equal((await call("read", { tabId: a })).cwd, roots[0]);
  assert.equal((await call("read", { tabId: a })).alive, true);
  // Open another panel using the current conversation; never rebind A's process.
  await page.evaluate(
    (sessionId) =>
      window.dispatchEvent(
        new CustomEvent("modera:notification-panel", {
          detail: { id: "pal.terminal.panel", sessionId, resource: "manual-b" },
        }),
      ),
    records[1].id,
  );
  await expect.poll(() => guestFor(records[1].id)).toBeTruthy();
  id = await guestFor(records[1].id);
  const b = (await guest("window.palPlugin.snapshot()")).view.data.tabId;
  await guest("window.palPlugin.terminal.attach()");
  assert.notEqual(b, a);
  assert.equal((await call("read", { tabId: b })).cwd, roots[1]);
  await assert.rejects(call("read", { tabId: a }));
  await call("input", { tabId: b, data: "echo PAL_B_PROCESS\r" });
  await expect
    .poll(async () => (await call("read", { tabId: b })).raw)
    .toContain("PAL_B_PROCESS");
  id = first;
  assert.equal(
    (await call("read", { tabId: a })).raw.includes("PAL_B_PROCESS"),
    false,
  );
  const alive = (pid) =>
    app.evaluate((_, pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    }, pid);
  // Closing via command also closes a manually launched resource, and kills its PTY.
  const oldPid = (await call("read", { tabId: a })).pid;
  await call("close", { tabId: a }).catch(() => {}); // Closing can destroy the caller before IPC resolves.
  await expect.poll(() => alive(oldPid)).toBe(false);
  await expect
    .poll(() =>
      app.evaluate(({ webContents }, id) => !!webContents.fromId(id), first),
    )
    .toBe(false);
  id = await guestFor(records[1].id);
  assert.equal((await call("read", { tabId: b })).alive, true);
  // Project disable while globally enabled must kill only B; re-enable gets a fresh PTY.
  const oldGuest = id,
    oldB = (await call("read", { tabId: b })).pid;
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("pal.terminal", "second", false),
  );
  await expect.poll(() => alive(oldB)).toBe(false);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.terminal",
      "second",
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.terminal",
      "second",
      true,
      ticket.value.token,
    );
  });
  await expect
    .poll(() =>
      page.evaluate(
        async (sessionId) =>
          (await window.modera.plugins.uiList("second", sessionId)).some(
            (item) => item.id === "pal.terminal.panel",
          ),
        records[1].id,
      ),
    )
    .toBe(true);
  await page.evaluate(
    (sessionId) =>
      window.dispatchEvent(
        new CustomEvent("modera:notification-panel", {
          detail: {
            id: "pal.terminal.panel",
            sessionId,
            resource: "re-enabled",
          },
        }),
      ),
    records[1].id,
  );
  await expect.poll(() => guestFor(records[1].id)).toBeTruthy();
  id = await guestFor(records[1].id);
  assert.notEqual(id, oldGuest);
  const next = (await guest("window.palPlugin.snapshot()")).view.data.tabId;
  assert.notEqual(next, b);
  await assert.rejects(call("read", { tabId: b }));
  await guest("window.palPlugin.terminal.attach()");
  const nextPid = (await call("read", { tabId: next })).pid;
  await mkdir(resolve("artifacts/desktop/terminal-pal"), { recursive: true });
  const capture = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    id,
  );
  await writeFile(
    resolve("artifacts/desktop/terminal-pal/panel.png"),
    Buffer.from(capture, "base64"),
  );
  await page
    .locator(".panel-tab")
    .last()
    .getByRole("button", { name: /关闭标签|Close tab/ })
    .click();
  await expect.poll(() => alive(nextPid)).toBe(false);
  await page.evaluate(
    (sessionId) =>
      window.dispatchEvent(
        new CustomEvent("modera:notification-panel", {
          detail: {
            id: "pal.terminal.panel",
            sessionId,
            resource: "global-cleanup",
          },
        }),
      ),
    records[1].id,
  );
  await expect.poll(() => guestFor(records[1].id)).toBeTruthy();
  id = await guestFor(records[1].id);
  await guest("window.palPlugin.terminal.attach()");
  const finalTab = (await guest("window.palPlugin.snapshot()")).view.data.tabId;
  const finalPid = (await call("read", { tabId: finalTab })).pid;

  await page.evaluate(async () => {
    await window.modera.plugins.setEnabled("pal.terminal", "second", null);
    await window.modera.plugins.setEnabled("pal.terminal", null, false);
  });
  await expect.poll(() => alive(finalPid)).toBe(false);
  console.log(
    "PAL terminal: real PTYs, command input/resize, pinned A/B, cross-session denial, close, scope disable/re-enable and cleanup passed.",
  );
} catch (error) {
  console.error(logs.slice(-10000));
  throw error;
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
