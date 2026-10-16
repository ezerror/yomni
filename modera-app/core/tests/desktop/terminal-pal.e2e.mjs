import { createTestRenderer } from "./dev-renderer.mjs";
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
const renderer = await createTestRenderer(data);
let app,
  logs = "";
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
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
      async () => {
        for (const candidate of app.windows()) {
          try {
            if (await candidate.locator(".workspace").count()) {
              page = candidate;
              return true;
            }
          } catch {}
        }
        return false;
      },
      { timeout: 20000 },
    )
    .toBe(true);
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
  // Observe real host-panel IPC in the test process; no diagnostic API in product UI.
  await app.evaluate(({ ipcMain }) => {
    const handler = ipcMain._invokeHandlers.get("plugins:host-panel-open");
    globalThis.terminalPanels = [];
    ipcMain.removeHandler("plugins:host-panel-open");
    ipcMain.handle("plugins:host-panel-open", async (...args) => {
      const result = await handler(...args);
      globalThis.terminalPanels.push({ ...result, request: args[1] });
      return result;
    });
  });
  await page.locator(".panel-toggle").click();
  await page.getByRole("button", { name: /^(终端|Terminal)/ }).click();
  const panelFor = (sessionId, resource) =>
    app.evaluate(
      (_, { sessionId, resource }) =>
        globalThis.terminalPanels.findLast(
          (entry) =>
            entry.view.data.binding?.sessionId === sessionId &&
            (!resource || entry.request.resource === resource),
        ),
      { sessionId, resource },
    );
  await expect.poll(() => panelFor(records[0].id)).toBeTruthy();
  let panel = await panelFor(records[0].id);
  let token = panel.token;
  const call = (name, input) =>
    page.evaluate(
      ({ token, name, input }) =>
        window.modera.plugins.hostPanelCall(token, "command", {
          id: "pal.terminal." + name,
          input,
        }),
      { token, name, input },
    );
  const snapshot = { view: panel.view };
  const a = snapshot.view.data.tabId;
  await expect(page.locator(".terminal-shell")).toBeVisible();
  assert.equal(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .some(
          (item) =>
            item.getURL().startsWith("df-plugin-ui://") &&
            item.getURL().includes("terminal.html"),
        ),
    ),
    false,
  );
  if (process.platform === "win32") {
    await expect
      .poll(async () => (await call("read", { tabId: a })).text, {
        timeout: 12000,
      })
      .toContain("Windows PowerShell");
    await expect
      .poll(async () => (await call("read", { tabId: a })).text)
      .toContain("PS ");
  }
  await mkdir(resolve("artifacts/desktop"), { recursive: true });
  await page.screenshot({
    path: resolve("artifacts/desktop/terminal-pal-initial.png"),
  });
  const original = await call("read", { tabId: a });
  assert.equal(original.cwd, roots[0]);
  assert.equal(original.alive, true);
  assert.equal(snapshot.view.title, "终端");
  assert.equal(snapshot.view.data.binding.projectId, "default");
  assert.equal(await page.locator(".terminal-binding").count(), 0);
  await call("input", { tabId: a, data: "echo PAL_A_PROCESS\r" });
  await expect
    .poll(async () => (await call("read", { tabId: a })).raw)
    .toContain("PAL_A_PROCESS");
  await call("resize", { tabId: a, cols: 111, rows: 31 });
  assert.equal((await call("read", { tabId: a })).cols, 111);
  // The terminal is now in the host DOM: exercise live dock resizing, not native view bounds.
  const handle = page.getByRole("separator", {
    name: "调整面板宽度",
    exact: true,
  });
  const bounds = await handle.boundingBox();
  assert.ok(bounds);
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(bounds.x - 100, bounds.y + bounds.height / 2, {
    steps: 12,
  });
  await page.screenshot({
    path: resolve("artifacts/desktop/terminal-pal-drag.png"),
  });
  await page.mouse.up();
  assert.equal((await call("read", { tabId: a })).pid, original.pid);
  await expect(page.locator(".terminal-shell")).toBeVisible();
  const first = token;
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
  await expect.poll(() => panelFor(records[1].id, "manual-b")).toBeTruthy();
  panel = await panelFor(records[1].id, "manual-b");
  token = panel.token;
  const b = panel.view.data.tabId;
  assert.notEqual(b, a);
  assert.equal((await call("read", { tabId: b })).cwd, roots[1]);
  await assert.rejects(call("read", { tabId: a }));
  await call("input", { tabId: b, data: "echo PAL_B_PROCESS\r" });
  await expect
    .poll(async () => (await call("read", { tabId: b })).raw)
    .toContain("PAL_B_PROCESS");
  token = first;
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
  await assert.rejects(call("read", { tabId: a }));
  token = (await panelFor(records[1].id, "manual-b")).token;
  assert.equal((await call("read", { tabId: b })).alive, true);
  // Project disable while globally enabled must kill only B; re-enable gets a fresh PTY.
  const oldToken = token,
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
  await expect
    .poll(async () => (await panelFor(records[1].id, "re-enabled"))?.token)
    .toBeTruthy();
  panel = await panelFor(records[1].id, "re-enabled");
  token = panel.token;
  assert.notEqual(token, oldToken);
  const next = panel.view.data.tabId;
  assert.notEqual(next, b);
  await assert.rejects(call("read", { tabId: b }));
  const nextPid = (await call("read", { tabId: next })).pid;
  await page.screenshot({
    path: resolve("artifacts/desktop/terminal-pal-panel.png"),
  });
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
  const previousToken = token;
  await expect
    .poll(async () => (await panelFor(records[1].id, "global-cleanup"))?.token)
    .toBeTruthy();
  panel = await panelFor(records[1].id, "global-cleanup");
  token = panel.token;
  assert.notEqual(token, previousToken);
  const finalTab = panel.view.data.tabId;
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
  console.log(
    await app?.firstWindow().then((p) =>
      p.evaluate(async () => ({
        ui: await window.modera.plugins.uiList("default"),
        body: document.body.innerText.slice(-5000),
      })),
    ),
  );
  throw error;
} finally {
  await app?.close();
  await renderer?.close();
  await rm(data, { recursive: true, force: true });
}
