import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const data = await mkdtemp(join(tmpdir(), "modera-lightweight-"));
const workspace = join(data, "workspace");
const secondWorkspace = join(data, "second-workspace");
await mkdir(secondWorkspace);
await writeFile(join(secondWorkspace, "second-zero.txt"), "");
await mkdir(join(workspace, "nested"), { recursive: true });
await writeFile(join(workspace, "zero.txt"), "");
await writeFile(join(workspace, "nested", "empty.txt"), "");
await writeFile(join(workspace, "full.txt"), "data");
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      { id: "default", name: "fixture", source: "local", path: workspace },
      { id: "second", name: "second", source: "local", path: secondWorkspace },
    ],
  }),
);
let app;
let hostLogs = "";
const records = ["default", "second"].map((projectId) => {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    projectId,
    title: `Saved ${projectId}`,
    createdAt: now,
    updatedAt: now,
    messages: [
      { id: randomUUID(), role: "user", content: "Fixture", createdAt: now },
    ],
  };
});
await mkdir(join(data, "sessions", "conversations"), { recursive: true });
for (const record of records)
  await writeFile(
    join(data, "sessions", "conversations", `${record.id}.json`),
    JSON.stringify(record),
  );
await writeFile(
  join(data, "sessions", "index.json"),
  JSON.stringify(records.map(({ messages, createdAt, ...summary }) => summary)),
);
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  app.process().stderr.on("data", (bytes) => {
    hostLogs += bytes.toString();
  });
  const page = await app.firstWindow();
  // The isolated fixture may include the workspace's local account gate.
  // Use its public setup API; never bypass the guard or touch a real user store.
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
          username: "panel-fixture",
          displayName: "Panel fixture",
          password,
        }),
      randomUUID(),
    );
  }
  const captureWindow = async (label) => {
    if (!process.env.MODERA_PANEL_CAPTURE_DIR) return;
    const bytes = await app.evaluate(
      async ({ BrowserWindow, desktopCapturer }) => {
        const window = BrowserWindow.getAllWindows().find((item) =>
          item.webContents.getURL().includes("index.html"),
        );
        const [width, height] = window.getSize();
        const source = (
          await desktopCapturer.getSources({
            types: ["window"],
            thumbnailSize: { width, height },
          })
        ).find((item) => item.id === window.getMediaSourceId());
        if (!source || source.thumbnail.isEmpty())
          throw new Error("Native window capture unavailable");
        return source.thumbnail.toPNG().toString("base64");
      },
    );
    await mkdir(process.env.MODERA_PANEL_CAPTURE_DIR, { recursive: true });
    await writeFile(
      join(process.env.MODERA_PANEL_CAPTURE_DIR, `${label}.png`),
      Buffer.from(bytes, "base64"),
    );
  };
  const watchPresentation = (ids, cold = false) =>
    app.evaluate(
      ({ BrowserWindow, WebContentsView }, { ids, cold, delay }) => {
        globalThis.__panelFrames = [
          {
            shown: BrowserWindow.getAllWindows()
              .flatMap((window) => window.contentView.children)
              .filter(
                (view) =>
                  ids.includes(view.webContents?.id) && view.getVisible(),
              )
              .map((view) => view.webContents.id),
          },
        ];
        globalThis.__watchedPanels = ids;
        globalThis.__watchColdPanel = cold;
        globalThis.__panelThemeDelay = delay;
        if (globalThis.__panelVisibilityPatched) return;
        globalThis.__panelVisibilityPatched = true;
        const original = WebContentsView.prototype.setVisible;
        WebContentsView.prototype.setVisible = function (visible) {
          if (globalThis.__watchColdPanel) {
            if (
              this.webContents.getURL().startsWith("df-plugin-ui://") &&
              !globalThis.__watchedPanels.includes(this.webContents.id)
            )
              globalThis.__watchedPanels.push(this.webContents.id);
            if (!this.webContents.__themeDelay) {
              this.webContents.__themeDelay = true;
              const execute = this.webContents.executeJavaScript.bind(
                this.webContents,
              );
              this.webContents.executeJavaScript = async (source, ...rest) => {
                if (source.includes("__moderaThemeRevision"))
                  await new Promise((resolve) =>
                    setTimeout(resolve, globalThis.__panelThemeDelay),
                  );
                return execute(source, ...rest);
              };
            }
          }
          original.call(this, visible);
          if (!globalThis.__watchedPanels.includes(this.webContents.id)) return;
          const call = {
            id: this.webContents.id,
            visible,
            stack: new Error().stack,
          };
          setImmediate(() => {
            const views = BrowserWindow.getAllWindows().flatMap(
              (window) => window.contentView.children,
            );
            const shown = views
              .filter(
                (view) =>
                  globalThis.__watchedPanels.includes(view.webContents?.id) &&
                  view.getVisible(),
              )
              .map((view) => view.webContents.id);
            globalThis.__panelFrames.push({ shown, call });
          });
        };
      },
      { ids, cold, delay: process.env.MODERA_PANEL_CAPTURE_DIR ? 2000 : 500 },
    );
  const assertContinuousPresentation = async () => {
    const frames = await app.evaluate(() => globalThis.__panelFrames);
    assert(frames.length > 0, "Native visibility changes must be observed");
    assert(
      frames.every((frame) => frame.shown.length > 0),
      `Panel exposed the placeholder: ${JSON.stringify(frames)}`,
    );
    await app.evaluate(() => {
      globalThis.__watchedPanels = [];
      globalThis.__watchColdPanel = false;
    });
  };
  const waitPresented = async (id) =>
    expect
      .poll(() =>
        app.evaluate(
          ({ BrowserWindow }, id) =>
            BrowserWindow.getAllWindows()
              .flatMap((window) => window.contentView.children)
              .some((view) => view.webContents?.id === id && view.getVisible()),
          id,
        ),
      )
      .toBe(true);
  await page.locator(".workspace").waitFor();
  // Hidden native guests are allowed to receive no animation frames. Exercise
  // that condition for host theme initialization without changing plugin code.
  await app.evaluate(({ webContents }) => {
    const prototype = Object.getPrototypeOf(webContents.getAllWebContents()[0]);
    const execute = prototype.executeJavaScript;
    prototype.executeJavaScript = function (source, ...rest) {
      if (source.includes("__moderaThemeRevision"))
        source = `(() => { const requestAnimationFrame = () => 0; return (${source}); })()`;
      return execute.call(this, source, ...rest);
    };
  });
  const chooseDirectory = (directory) =>
    app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, directory);
  await page
    .locator(".project-row")
    .getByRole("button", { name: "fixture", exact: true })
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved default" })
    .first()
    .click();
  await chooseDirectory(
    resolve("../modera-plugin-starter/examples/empty-files"),
  );
  await page.evaluate(async () => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable(
      "example.empty-files",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "example.empty-files",
      null,
      true,
      ticket.value.token,
    );
  });
  await page.locator(".panel-toggle").click();
  await expect(
    page.getByRole("button", { name: "空文件统计", exact: true }),
  ).toBeVisible();
  // Fault injection is confined to this isolated test process.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const original = ipcMain._invokeHandlers.get("plugins:ui-list");
    if (!original)
      throw new Error("Missing catalog handler for fault injection");
    let remaining = 1;
    ipcMain.removeHandler("plugins:ui-list");
    ipcMain.handle("plugins:ui-list", (event, input) => {
      if (remaining-- > 0) throw new Error("Injected catalog read failure");
      return original(event, input);
    });
    for (const window of BrowserWindow.getAllWindows())
      window.webContents.send("plugins:ui-changed", {});
  });
  await expect(page.locator(".panel-catalog-error")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "空文件统计", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".panel-catalog-error")).toHaveCount(0);
  await page.getByRole("button", { name: "空文件统计", exact: true }).click();
  const guestId = () =>
    app.evaluate(async ({ webContents }) => {
      for (const item of webContents.getAllWebContents()) {
        if (!item.getURL().startsWith("df-plugin-ui://")) continue;
        try {
          const active = await item.executeJavaScript(
            "document.getElementById('count') && window.moderaPlugin.workspace.current().then(() => true)",
          );
          if (active) return item.id;
        } catch {}
      }
    });
  await expect.poll(guestId).toBeTruthy();
  let id = await guestId();
  const guest = (source) =>
    app.evaluate(
      ({ webContents }, input) =>
        webContents.fromId(input.id).executeJavaScript(input.source),
      { id, source },
    );
  const screenshot = async (name) => {
    const bytes = await app.evaluate(
      async ({ webContents }, guestId) =>
        (await webContents.fromId(guestId).capturePage())
          .toPNG()
          .toString("base64"),
      id,
    );
    await writeFile(
      resolve(`../../modera-docs/development/assets/${name}.png`),
      Buffer.from(bytes, "base64"),
    );
  };
  await expect
    .poll(() => guest("document.getElementById('status')?.textContent"))
    .toBe("扫描完成。");
  assert.equal(
    await guest("document.getElementById('count').textContent"),
    "2",
  );
  assert.deepEqual(
    await guest(
      "Array.from(document.querySelectorAll('#files li'), item => item.textContent).sort()",
    ),
    ["nested/empty.txt", "zero.txt"],
  );
  assert.equal(await guest("typeof window.modera"), "undefined");
  assert.equal(
    await guest(
      "window.moderaPlugin.workspace.readDirectory('../').then(() => false, () => true)",
    ),
    true,
  );
  await guest("window.moderaPlugin.setTheme('light')");
  await expect
    .poll(() => guest("getComputedStyle(document.body).colorScheme"))
    .toBe("light");
  const light = await guest("getComputedStyle(document.body).backgroundColor");
  await screenshot("empty-files-light");
  await guest("window.moderaPlugin.setTheme('dark')");
  await expect
    .poll(() => guest("getComputedStyle(document.body).colorScheme"))
    .toBe("dark");
  assert.notEqual(
    await guest("getComputedStyle(document.body).backgroundColor"),
    light,
  );
  await screenshot("empty-files-dark");
  const firstId = id;
  await guest(
    "globalThis.__pageMarker = 'retained-A'; localStorage.setItem('project-test', 'A')",
  );
  const indexedMarker = (write) => `new Promise((resolve, reject) => {
    const open = indexedDB.open('project-isolation', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('markers');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('markers', ${write ? "'readwrite'" : "'readonly'"});
      const request = tx.objectStore('markers').${write ? "put('A', 'project')" : "get('project')"};
      let value = null; request.onsuccess = () => { value = request.result ?? null; };
      tx.oncomplete = () => { db.close(); resolve(value); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  })`;
  await guest(indexedMarker(true));
  await waitPresented(firstId);
  await captureWindow("before-switch");
  await watchPresentation([firstId], true);
  await page
    .locator(".project-row")
    .getByRole("button", { name: "second", exact: true })
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved second" })
    .first()
    .click();
  await expect
    .poll(() =>
      guest(
        "window.moderaPlugin.workspace.current().then(() => false, () => true)",
      ),
    )
    .toBe(true);
  await expect.poll(() => guest("document.documentElement.inert")).toBe(true);
  await waitPresented(firstId);
  await captureWindow("during-cold-switch");
  await expect.poll(guestId).toBeTruthy();
  await expect
    .poll(async () => {
      const next = await guestId();
      if (!next || next === firstId) return "";
      id = next;
      return guest("document.getElementById('workspace')?.textContent");
    })
    .toBe(secondWorkspace);
  await expect
    .poll(() => guest("document.getElementById('status')?.textContent"))
    .toBe("扫描完成。");
  assert.equal(
    await guest("document.getElementById('count').textContent"),
    "1",
  );
  assert.deepEqual(
    await guest(
      "Array.from(document.querySelectorAll('#files li'), item => item.textContent)",
    ),
    ["second-zero.txt"],
  );
  const secondId = id;
  await waitPresented(secondId);
  await assertContinuousPresentation();
  await captureWindow("after-cold-switch");
  assert.equal(await guest("localStorage.getItem('project-test')"), null);
  assert.equal(await guest(indexedMarker(false)), null);
  await guest(
    "globalThis.__pageMarker = 'retained-B'; localStorage.setItem('project-test', 'B')",
  );
  await watchPresentation([firstId, secondId]);
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved default" })
    .first()
    .click();
  await expect
    .poll(async () => {
      const next = await guestId();
      if (!next || next === secondId) return "";
      id = next;
      return guest("document.getElementById('workspace')?.textContent");
    })
    .toBe(workspace);
  assert.equal(id, firstId, "Project A must reuse its original isolated page");
  await assertContinuousPresentation();
  assert.equal(await guest("globalThis.__pageMarker"), "retained-A");
  assert.equal(await guest("localStorage.getItem('project-test')"), "A");
  assert.equal(await guest(indexedMarker(false)), "A");
  assert.equal(
    await app.evaluate(
      ({ webContents }, previousId) => !!webContents.fromId(previousId),
      secondId,
    ),
    true,
    "Inactive project B page must remain cached",
  );
  await expect
    .poll(() => guest("document.getElementById('count')?.textContent"))
    .toBe("2");
  // A file reference remains bound to its opening conversation even though
  // the new ordinary file-manager launcher follows the current workspace.
  await page.evaluate(async (sessionId) => {
    const descriptor = (
      await window.modera.plugins.uiList("default", sessionId)
    ).find((item) => item.accepts === "file");
    if (!descriptor || descriptor.scope !== "project")
      throw new Error("New file manager must opt into workspace following");
    window.dispatchEvent(
      new CustomEvent("modera:notification-panel", {
        detail: {
          id: descriptor.id,
          sessionId,
          resource: JSON.stringify({ path: "full.txt" }),
        },
      }),
    );
  }, records[0].id);
  const fileGuestId = () =>
    app.evaluate(async ({ webContents }) => {
      for (const item of webContents.getAllWebContents()) {
        if (!item.getURL().startsWith("df-plugin-ui://")) continue;
        try {
          if (
            await item.executeJavaScript(
              "document.querySelector('.tree-panel') && window.moderaPlugin.snapshot().then(() => true)",
            )
          )
            return item.id;
        } catch {}
      }
    });
  await expect.poll(fileGuestId).toBeTruthy();
  let fileId = await fileGuestId();
  const fileGuest = (source) =>
    app.evaluate(
      ({ webContents }, input) =>
        webContents.fromId(input.id).executeJavaScript(input.source),
      { id: fileId, source },
    );
  const fileA = fileId;
  await waitPresented(fileA);
  await expect
    .poll(() =>
      fileGuest(
        "window.moderaPlugin.snapshot().then(s => s.view.data.rootEntries.map(e => e.name).sort())",
      ),
    )
    .toEqual(["full.txt", "nested", "zero.txt"]);
  await fileGuest(
    "globalThis.__fileMarker = 'retained-file-A'; localStorage.setItem('file-project-test', 'A')",
  );
  await fileGuest(
    "globalThis.__bindingEvents = []; window.moderaPlugin.workspace.onChanged(e => globalThis.__bindingEvents.push(e)); true",
  );
  await watchPresentation([fileA]);
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved second" })
    .first()
    .click();
  await expect
    .poll(async () => {
      const next = await fileGuestId();
      if (!next) return undefined;
      fileId = next;
      return fileGuest(
        "window.moderaPlugin.snapshot().then(s => s.view.data.rootEntries.map(e => e.name).sort())",
      );
    })
    .toEqual(["full.txt", "nested", "zero.txt"]);
  assert.equal(
    fileId,
    fileA,
    "File reference panel must keep its opening conversation, including on first visits to another project",
  );
  assert.equal(
    await fileGuest("localStorage.getItem('file-project-test')"),
    "A",
  );
  await waitPresented(fileId);
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved default" })
    .first()
    .click();
  await expect.poll(fileGuestId).toBe(fileA);
  await assertContinuousPresentation();
  assert.deepEqual(
    await fileGuest("globalThis.__bindingEvents"),
    [],
    "Catalog and current project changes must not suspend a file reference panel",
  );
  fileId = fileA;
  assert.equal(await fileGuest("globalThis.__fileMarker"), "retained-file-A");
  assert.equal(
    await fileGuest("localStorage.getItem('file-project-test')"),
    "A",
  );
  for (const error of [
    "Conversation unavailable in this project",
    "Invalid project workbench request",
    "Custom frontend unavailable",
    "UI contribution unavailable",
  ])
    assert.equal(hostLogs.includes(error), false, hostLogs);
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("example.empty-files", null, false),
  );
  await expect
    .poll(() =>
      app.evaluate(
        ({ webContents }, guestId) => !!webContents.fromId(guestId),
        id,
      ),
    )
    .toBe(false);
  console.log(
    "Panel lifecycle: cold and cached presentation, isolated storage, fixed file reference binding, catalog recovery, theme and disable passed.",
  );
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
