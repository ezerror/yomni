import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { workspacePage } from "./account-pages.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `application-exit-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const trace = join(artifacts, "lifecycle.jsonl");
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `
import { app, BrowserWindow, ipcMain } from "electron";
import { appendFileSync } from "node:fs";
app.setPath("userData", process.env.YOMNI_TEST_DATA);
const record = (event) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ event, windows: BrowserWindow.getAllWindows().length }) + "\\n");
globalThis.cancelNextQuit = false;
// YOMNI_TEST_DATA disables the real tray; supply the same isolated close-state fixture as bootstrap.mjs.
ipcMain.handle("desktop-shell:close-state", () => ({ open: false, tray: false }));
app.on("before-quit", (event) => {
  record("before-quit");
  if (globalThis.cancelNextQuit) {
    globalThis.cancelNextQuit = false;
    event.preventDefault();
    record("quit-cancelled");
  }
});
app.on("will-quit", () => record("will-quit"));
app.on("quit", () => record("quit"));
app.on("browser-window-created", (_event, window) => window.on("closed", () => record("window-closed")));
await import(${JSON.stringify(new URL("../../out/main/index.js", import.meta.url).href)});
`,
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_DATA: data,
  YOMNI_DEFAULT_CONFIG: resolve("config/default.yml"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const stderr = [],
  errors = [];
try {
  app = await electron.launch({ args: [bootstrap], env });
  app.process().stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "exit-fixture",
      displayName: "Exit fixture",
      password: "exit-fixture-123456",
    }),
  );
  const page = await workspacePage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(page.locator(".workspace")).toBeVisible();
  const mounted = await page.evaluate(() =>
    window.yomni.plugins.workspaceSlotCall({
      projectId: "independent",
      locale: "en",
      request: {
        operation: "mount",
        slot: "yomni.app-shell.workspace-modes",
        context: {},
      },
    }),
  );
  assert(mounted.snapshot.contributions.length > 0);
  await page.screenshot({
    path: join(artifacts, "workspace.png"),
    animations: "disabled",
  });
  // A cancelled quit must leave the same live plugin instance usable.
  await app.evaluate(({ app }) => {
    globalThis.cancelNextQuit = true;
    app.quit();
  });
  const snapshot = await page.evaluate(
    (mount) =>
      window.yomni.plugins.workspaceSlotCall({
        projectId: "independent",
        locale: "en",
        request: { operation: "snapshot", mount },
      }),
    mounted.id,
  );
  assert.deepEqual(
    snapshot.contributions.map((item) => item.handle),
    mounted.snapshot.contributions.map((item) => item.handle),
  );
  // Explicit disposal and late duplicate disposal are both normal cleanup.
  await page.evaluate(async (mount) => {
    const request = {
      projectId: "independent",
      locale: "en",
      request: { operation: "dispose", mount },
    };
    await window.yomni.plugins.workspaceSlotCall(request);
    await window.yomni.plugins.workspaceSlotCall(request);
  }, mounted.id);
  const exited = once(app.process(), "exit", {
    signal: AbortSignal.timeout(20000),
  });
  await app.evaluate(({ app }) => {
    setTimeout(() => app.quit(), 10);
  });
  const [code, signal] = await exited;
  const exit = { code, signal };
  assert.equal(exit.code, 0);
  const events = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  assert(events.some((event) => event.event === "quit-cancelled"));
  assert(
    events
      .filter((event) => event.event === "will-quit")
      .every((event) => event.windows === 0),
  );
  assert(
    !stderr.join("").includes("Error occurred in handler"),
    stderr.join(""),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        exit,
        events,
        errors,
        stderr,
        cancelledQuitPreservedInstance: true,
        duplicateDispose: true,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, exit, errors }));
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify(
      { error: String(error.stack ?? error), stderr, errors },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await app?.close().catch(() => {});
}
