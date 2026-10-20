import JSZip from "jszip";
import { createHash } from "node:crypto";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { createTestRenderer } from "./dev-renderer.mjs";

const data = await mkdtemp(join(tmpdir(), "browser-chrome-store-"));
const output = resolve("artifacts/desktop/browser-chrome-store");
await mkdir(output, { recursive: true });
const record = {
  id: randomUUID(),
  projectId: "default",
  title: "Store fixture",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [],
};
await mkdir(join(data, "sessions/conversations"), { recursive: true });
await mkdir(join(data, "project"));
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Fixture",
        source: "local",
        path: join(data, "project"),
      },
    ],
  }),
);
await writeFile(
  join(data, "sessions/conversations", record.id + ".json"),
  JSON.stringify(record),
);
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify([{ ...record, messages: undefined }]),
);
const key = Buffer.from("store-runtime-fixture-public-key");
const id = createHash("sha256")
  .update(key)
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const zip = new JSZip();
zip.file(
  "manifest.json",
  JSON.stringify({
    manifest_version: 3,
    name: "Store runtime fixture",
    version: "1.0.0",
    permissions: ["storage"],
  }),
);
const header = Buffer.alloc(16);
header.write("Cr24");
header.writeUInt32LE(2, 4);
header.writeUInt32LE(key.length, 8);
const crx = Buffer.concat([
  header,
  key,
  await zip.generateAsync({ type: "nodebuffer" }),
]).toString("base64");
const fixture = `<!doctype html><html><head><title>Store fixture</title><script>
window.initialStoreBridge=!!chrome.webstorePrivate;
window.events=[]; window.results=[];
chrome.management.onInstalled.addListener(e=>events.push('installed:'+e.id));
chrome.management.onUninstalled.addListener(e=>events.push('uninstalled:'+e));
function refresh(){chrome.webstorePrivate.getExtensionStatus('${id}',null,status=>{document.getElementById('status').textContent=status})}
function begin(){chrome.webstorePrivate.beginInstallWithManifest3({id:'${id}',manifest:'{"name":"FORGED PAGE NAME"}'},result=>{results.push(result);if(result==='')chrome.webstorePrivate.completeInstall('${id}',()=>{results.push(chrome.runtime.lastError?.message||'complete');refresh()})})}
function uninstallFixture(){results.push('remove-click');chrome.management.uninstall('${id}',{showConfirmDialog:false},()=>{results.push(chrome.runtime.lastError?.message||'removed');refresh()})}
</script></head><body style="font:16px Arial"><button id="add" onclick="begin()">Add to Chrome</button><button id="remove" onclick="uninstallFixture()">Remove</button><div id="status"></div><script>refresh()</script></body></html>`;

let app;
let logs = "";
const renderer = await createTestRenderer(data);
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  app.process().stdout.on("data", (chunk) => {
    logs += chunk;
  });
  app.process().stderr.on("data", (chunk) => {
    logs += chunk;
  });
  let page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "browser-fixture",
          displayName: "Browser fixture",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows())
          if (
            await candidate
              .locator(".workspace")
              .count()
              .catch(() => 0)
          ) {
            page = candidate;
            return true;
          }
        return false;
      },
      { timeout: 25000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  await page
    .locator(".conversation-row")
    .filter({ hasText: record.title })
    .first()
    .click();
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("Existing draft.");
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.browser",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.browser",
      null,
      true,
      ticket.value.token,
    );
  });

  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get("plugins:host-panel-open");
    ipcMain.removeHandler("plugins:host-panel-open");
    ipcMain.handle("plugins:host-panel-open", async (...args) => {
      const panel = await original(...args);
      if (args[1]?.id === "modera.browser.preview")
        globalThis.browserPanel = panel;
      return panel;
    });
  });
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page.getByRole("button", { name: /^(浏览器|Browser)/ }).click();
  await expect(page.locator(".browser-panel")).toBeVisible();
  await expect
    .poll(() => app.evaluate(() => globalThis.browserPanel?.token))
    .toBeTruthy();
  const token = await app.evaluate(() => globalThis.browserPanel.token);
  await app.evaluate(
    async ({ session, net }, { fixture, crx }) => {
      const ses = session.fromPartition("persist:plugin-web-modera.browser");
      await ses.protocol.handle("https", (request) => {
        const u = new URL(request.url);
        if (u.hostname === "clients2.google.com")
          return new Response(Buffer.from(crx, "base64"), {
            headers: { "content-type": "application/x-chrome-extension" },
          });
        if (
          u.hostname === "chromewebstore.google.com" &&
          u.pathname.includes("/runtime-fixture/")
        )
          return new Response(fixture, {
            headers: { "content-type": "text/html" },
          });
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      });
    },
    { fixture, crx },
  );
  const command = (input) =>
    page.evaluate(
      ({ token, input }) =>
        window.modera.plugins.hostPanelCall(token, "web-command", input),
      { token, input },
    );
  const storeUrl = `https://chromewebstore.google.com/detail/runtime-fixture/${id}`;
  await command({ type: "navigate", url: storeUrl });
  let guestId;
  await expect
    .poll(
      async () =>
        (guestId = await app.evaluate(
          ({ webContents }, url) =>
            webContents.getAllWebContents().find((w) => w.getURL() === url)?.id,
          storeUrl,
        )),
    )
    .toBeTruthy();
  const read = (script) =>
    app.evaluate(
      ({ webContents }, { guestId, script }) =>
        webContents.fromId(guestId).executeJavaScript(script),
      { guestId, script },
    );
  const click = (selector) =>
    app.evaluate(
      async ({ webContents }, { guestId, selector }) => {
        const wc = webContents.fromId(guestId);
        const p = await wc.executeJavaScript(
          "(()=>{const r=document.querySelector(" +
            JSON.stringify(selector) +
            ").getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()",
        );
        wc.focus();
        wc.sendInputEvent({ type: "mouseMove", ...p });
        await new Promise((r) => setTimeout(r, 60));
        wc.sendInputEvent({
          type: "mouseDown",
          button: "left",
          clickCount: 1,
          ...p,
        });
        await new Promise((r) => setTimeout(r, 30));
        wc.sendInputEvent({
          type: "mouseUp",
          button: "left",
          clickCount: 1,
          ...p,
        });
      },
      { guestId, selector },
    );
  await expect.poll(() => read("window.initialStoreBridge")).toBe(true);
  for (const theme of ["light", "dark"]) {
    await page.evaluate(async (mode) => {
      const theme = await import("/src/app/theme.ts");
      theme.saveThemePreferences({ ...theme.readThemePreferences(), mode });
    }, theme);
    await click("#add");
    const modal = page.locator("dialog[open]");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Store runtime fixture");
    await expect(modal).toContainText("storage");
    await expect(modal).not.toContainText("FORGED");
    await page.screenshot({ path: join(output, `store-confirm-${theme}.png`) });
    await modal.getByRole("button", { name: "取消", exact: true }).click();
    await expect(modal).toHaveCount(0);
  }
  await click("#add");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "添加扩展程序", exact: true })
    .click();
  await expect
    .poll(() => read('document.querySelector("#status").textContent'))
    .toBe("enabled");
  await page.getByRole("button", { name: "扩展", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Store runtime fixture", exact: true }),
  ).toContainText("Store runtime fixture");
  await page.screenshot({ path: join(output, "store-installed.png") });
  await page.keyboard.press("Escape");
  await click("#remove");
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "移除", exact: true })
    .click();
  await expect
    .poll(() => read('document.querySelector("#status").textContent'))
    .toBe("installable");
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "store page bridge",
          "shared light/dark confirmation",
          "cancel preserves state",
          "verified manifest",
          "store install reflected in extension menu",
          "store uninstall refreshes state",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: store page buttons and public confirmation in the complete host.",
  );
} catch (error) {
  await writeFile(
    join(output, "failure.log"),
    String(error.stack || error) + "\n" + logs,
  );
  if (app)
    await app
      .firstWindow()
      .then((p) => p.screenshot({ path: join(output, "failed.png") }))
      .catch(() => {});
  throw error;
} finally {
  if (app) await app.close();
  await renderer?.close();
}
