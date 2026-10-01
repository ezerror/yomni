import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-voice-input-"));
let app;
try {
  app = await electron.launch({ args: [resolve("core/tests/desktop/bootstrap.mjs"), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"], env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" } });
  const page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await app.evaluate(({ dialog }, pluginPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [pluginPath] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, resolve("../modera-plugins/plugins/voice-input"));
  await page.evaluate(async () => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable("modera.voice-input", null, true);
    await window.modera.plugins.setEnabled("modera.voice-input", null, true, ticket.value.token);
  });
  const control = page.locator(".plugin-audio-input button").first();
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  await expect(page.locator(".composer .plugin-composer-actions")).toBeVisible();
  const microphoneBounds = await control.boundingBox();
  const sendBounds = await page.locator(".composer .send-button").last().boundingBox();
  expect(microphoneBounds.x + microphoneBounds.width).toBeLessThanOrEqual(sendBounds.x);
  expect(Math.abs(microphoneBounds.y + microphoneBounds.height / 2 - sendBounds.y - sendBounds.height / 2)).toBeLessThan(2);
  await expect(control).toHaveAttribute("aria-label", /准备|Prepare/);
  await page.locator(".composer textarea").fill("Existing draft");
  await page.screenshot({ path: join(data, "voice-install.png") });
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    globalThis.__voicePreparationState = { ready: false };
    ipcMain.removeHandler("plugins:ui-request");
    ipcMain.handle("plugins:ui-request", (_event, request) => {
      if (request.action) globalThis.__voicePreparationState = { ready: false, preparing: true, progress: { label: "创建语音环境" } };
      return { title: "Voice", children: [], live: !!globalThis.__voicePreparationState.preparing, audioInput: globalThis.__voicePreparationState };
    });
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("plugins:ui-changed", { owner: "modera.voice-input" });
  });
  const preparation = async audioInput => app.evaluate(({ BrowserWindow }, state) => {
    globalThis.__voicePreparationState = state;
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("plugins:ui-changed", { owner: "modera.voice-input" });
  }, audioInput);
  await control.click();
  await expect(page.locator(".plugin-audio-feedback")).toContainText("创建语音环境");
  await expect(control.locator(".plugin-audio-spinner")).toBeVisible();
  await preparation({ ready: false, preparing: true, progress: { label: "下载语音模型", completed: 42 * 1024 * 1024, total: 100 * 1024 * 1024 } });
  await expect(control.locator(".plugin-audio-progress")).toHaveAttribute("aria-valuenow", "42");
  await expect(page.locator(".plugin-audio-feedback")).toContainText("42.0 MB / 100.0 MB");
  await page.screenshot({ path: join(data, "voice-progress.png") });
  await preparation({ ready: false, preparing: true, progress: { label: "下载语音模型", completed: 43 * 1024 * 1024 } });
  await expect(control.locator(".plugin-audio-spinner")).toBeVisible();
  await expect(page.locator(".plugin-audio-feedback")).toContainText("43.0 MB");
  await preparation({ ready: false, preparing: false, error: "fetch failed (ETIMEDOUT)", progress: { label: "下载语音模型", completed: 43 * 1024 * 1024 } });
  await expect(page.getByRole("alert")).toContainText("ETIMEDOUT");
  await expect(page.getByRole("alert")).toContainText("下载语音模型失败");
  await expect(control).toBeEnabled();
  await page.setViewportSize({ width: 900, height: 700 });
  await page.screenshot({ path: join(data, "voice-download-error.png") });
  const feedbackBounds = await page.locator(".plugin-audio-feedback").boundingBox();
  expect(feedbackBounds.x).toBeGreaterThanOrEqual(0);
  expect(feedbackBounds.x + feedbackBounds.width).toBeLessThanOrEqual(900);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.locator(".plugin-audio-feedback")).toContainText("创建语音环境");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.setViewportSize({ width: 1400, height: 900 });
  // Substitute the engine boundary, leaving real capture, WAV encoding and draft insertion intact.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler("plugins:ui-request");
    ipcMain.handle("plugins:ui-request", () => ({ title: "Voice", children: [], audioInput: { ready: true } }));
    ipcMain.removeHandler("composer:call");
    ipcMain.handle("composer:call", (_event, request) => {
      if (!request.request.audio?.base64?.startsWith("UklGR")) throw new Error("Expected host WAV recording");
      return [{ type: "insertText", text: "语音识别测试" }];
    });
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("plugins:ui-changed", { owner: "modera.voice-input" });
  });
  // Reloading is not needed: usePluginView refreshes on the enable event.
  await expect(control).toHaveAttribute("aria-label", /语音输入|Voice input/);
  await control.click();
  await expect(control).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(400);
  await control.click();
  await expect(page.locator(".composer textarea")).toHaveValue("Existing draft\n语音识别测试");
  await control.click();
  await expect(control).toHaveAttribute("aria-pressed", "true");
  await page.locator(".plugin-audio-input button").nth(1).click();
  await expect(control).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".composer textarea")).toHaveValue("Existing draft\n语音识别测试");
  await page.screenshot({ path: join(data, "voice-draft.png") });
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("composer:call");
    ipcMain.handle("composer:call", async () => { await new Promise(resolve => setTimeout(resolve, 700)); return [{ type: "insertText", text: "Late result" }]; });
  });
  await control.click();
  await expect(control).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(400);
  await control.click();
  await page.locator(".plugin-audio-input button").nth(1).click();
  await page.waitForTimeout(900);
  await expect(page.locator(".composer textarea")).toHaveValue("Existing draft\n语音识别测试");
  await page.setViewportSize({ width: 900, height: 700 });
  const bounds = await control.boundingBox();
  await page.screenshot({ path: join(data, "voice-narrow.png") });
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(900);
  const off = await page.evaluate(async () => window.modera.plugins.prepareEnable("modera.voice-input", null, false));
  await page.evaluate(async token => window.modera.plugins.setEnabled("modera.voice-input", null, false, token), off.value.token);
  await expect(page.locator(".plugin-audio-input")).toHaveCount(0);
  console.log("PASS: preparation stages, byte progress, unknown size, visible failure and retry, capture, draft append, cancel, narrow layout and disable", data);
} finally { await app?.close(); }
