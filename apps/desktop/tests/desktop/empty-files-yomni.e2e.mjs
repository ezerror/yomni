import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "yomni-empty-files-"));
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
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  app.process().stdout.on("data", (bytes) => {
    logs += bytes;
  });
  app.process().stderr.on("data", (bytes) => {
    logs += bytes;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.yomni);
  if (
    await page.evaluate(
      async () =>
        window.yomni.userAccounts &&
        (await window.yomni.userAccounts.session()).setupRequired,
    )
  ) {
    await page.locator(".account-login").waitFor();
    await page.evaluate(
      (password) =>
        window.yomni.userAccounts.setup({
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
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, resolve("../../packages/create-yomni-plugin/examples/empty-files"));
  await page.evaluate(async () => {
    await window.yomni.plugins.importDirectory();
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.empty-files",
      true,
    );
    await window.yomni.plugins.setEnabled(
      "yomni.empty-files",
      true,
      ticket.value.token,
    );
  });
  const openEmptyPanel = async () => {
    const toggle = page
      .getByRole("button", { name: "切换侧栏", exact: true })
      .first();
    if ((await toggle.getAttribute("aria-pressed")) !== "true")
      await toggle.click();
    await page.getByRole("button", { name: /^空文件统计/ }).click();
  };
  await openEmptyPanel();
  const currentGuest = () =>
    app.evaluate(async ({ webContents }) => {
      for (const item of webContents.getAllWebContents()) {
        if (!item.getURL().startsWith("yomni-plugin-ui://")) continue;
        try {
          if (
            await item.executeJavaScript(
              "document.getElementById('count') && window.yomniPlugin.context.get().then(c => c.active)",
            )
          )
            return item.id;
        } catch {}
      }
    });
  await expect.poll(currentGuest).toBeTruthy();
  let id = await currentGuest();
  const guest = (source) =>
    app.evaluate(
      ({ webContents }, { id, source }) =>
        webContents.fromId(id).executeJavaScript(source),
      { id, source },
    );
  const status = () => guest("document.getElementById('status').textContent");
  const files = () =>
    guest(
      "Array.from(document.querySelectorAll('#files li'),e=>e.textContent).sort()",
    );
  await expect.poll(status).toBe("扫描完成。");
  assert.deepEqual(await files(), ["a-zero.txt", "nested/empty.txt"]);
  assert.equal(await guest("typeof window.yomni"), "undefined");
  assert.equal(
    await guest(
      "!('workspace' in window.yomniPlugin) && !('retain' in window.yomniPlugin.context) && !('create' in window.yomniPlugin.terminal)",
    ),
    true,
  );
  assert.equal(
    await guest(
      "window.yomniPlugin.command.execute('yomni.fs.write',{operation:'create',path:'forbidden.txt'}).then(()=>false,()=>true)",
    ),
    true,
  );
  assert.equal(
    await guest(
      "window.yomniPlugin.command.execute('yomni.fs.read',{operation:'directory',path:'..'}).then(()=>false,()=>true)",
    ),
    true,
  );
  await app.evaluate(({ BrowserWindow }, mode) => {
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.send("app:plugin-theme-request", mode);
  }, "light");
  await expect
    .poll(() => guest("getComputedStyle(document.body).colorScheme"))
    .toBe("light");
  const light = await guest("getComputedStyle(document.body).backgroundColor");
  await app.evaluate(({ BrowserWindow }, mode) => {
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.send("app:plugin-theme-request", mode);
  }, "dark");
  await expect
    .poll(() => guest("getComputedStyle(document.body).colorScheme"))
    .toBe("dark");
  assert.notEqual(
    await guest("getComputedStyle(document.body).backgroundColor"),
    light,
  );
  // Hold one completed response at the IPC boundary to force a late delivery.
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("yomni.command.execute");
    ipcMain.removeHandler("yomni.command.execute");
    ipcMain.handle("yomni.command.execute", async (event, request) => {
      const result = await original(event, request);
      if (
        globalThis.__holdEmpty &&
        request.id === "yomni.fs.read" &&
        request.input.operation === "directory"
      ) {
        globalThis.__holdEmpty = false;
        await new Promise((resolve) => {
          globalThis.__releaseEmpty = resolve;
        });
      }
      return result;
    });
    globalThis.__holdEmpty = true;
  });
  await guest("document.getElementById('scan').click()");
  await expect
    .poll(() => app.evaluate(() => !!globalThis.__releaseEmpty))
    .toBe(true);
  await guest("document.getElementById('cancel').click()");
  await app.evaluate(() => {
    globalThis.__releaseEmpty();
    delete globalThis.__releaseEmpty;
  });
  await expect.poll(status).toContain("已取消扫描");
  // The current bridge acceptance is independent of historical dock selectors.
  {
    const result = await page.evaluate(async (sessionId) => {
      const panel = await window.yomni.plugins.hostPanelOpen({
        id: "yomni.file-manager.panel",
        projectId: "default",
        sessionId,
        locale: "en",
      });
      const call = (operation, input) =>
        window.yomni.plugins.hostPanelCall(panel.token, operation, input);
      const listing = await call("yomni.command.execute", {
        id: "yomni.file-manager.list",
        input: { path: "" },
      });
      const available = await call("yomni.command.isAvailable", {
        id: "yomni.file-manager.list",
      });
      const blocked = await call("yomni.command.execute", {
        id: "yomni.fs.write",
        input: {},
      }).then(
        () => false,
        () => true,
      );
      const oldProtocolBlocked = await call("command", {
        id: "yomni.file-manager.list",
        input: { path: "" },
      }).then(
        () => false,
        () => true,
      );
      await call("suspend");
      const suspended = await call("yomni.command.execute", {
        id: "yomni.file-manager.list",
        input: { path: "" },
      }).then(
        () => false,
        () => true,
      );
      await call("resume");
      const resumed = await call("yomni.command.execute", {
        id: "yomni.file-manager.list",
        input: { path: "" },
      });
      await call("close");
      return {
        listing,
        available,
        blocked,
        oldProtocolBlocked,
        suspended,
        resumed,
      };
    }, records[0].id);
    assert.equal(result.available, true);
    assert.equal(result.blocked, true);
    assert.equal(result.oldProtocolBlocked, true);
    assert.equal(result.suspended, true);
    assert.ok(Array.isArray(result.listing.result.entries));
    assert.ok(Array.isArray(result.resumed.result.entries));
    assert.equal(Object.hasOwn(result.listing, "children"), false);
    assert.equal(Object.hasOwn(result.listing, "commandResult"), false);
    console.log(
      "Yomni command transport: isolated frontend, host panel, permissions, structured results, cancellation, suspend/resume and old protocol rejection passed.",
    );
  }
} catch (error) {
  console.error(logs.slice(-10000));
  throw error;
} finally {
  await app?.close();
  const owned = relative(resolve(tmpdir()), resolve(data));
  if (!owned || owned.startsWith("..") || isAbsolute(owned))
    throw new Error("Unsafe fixture cleanup");
  await rm(data, { recursive: true, force: true });
}
