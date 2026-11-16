import { _electron, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);
const artifacts = join(root, "artifacts/startup-smoke");
await mkdir(artifacts, { recursive: true });
const temporary = await mkdtemp(join(artifacts, "run-"));
const data =
  (process.env.YOMNI_STARTUP_REUSE_DATA ??
    process.env.YOMNI_STARTUP_REUSE_DATA) ||
  join(temporary, "data");
if (!resolve(data).startsWith(artifacts))
  throw new Error("Only isolated startup fixture data may be reused");
await mkdir(data, { recursive: true });
const bootstrap = join(temporary, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `
import {app,BrowserWindow} from 'electron';
app.setPath('userData',${JSON.stringify(data)});
for(const method of ['show','showInactive','focus'])BrowserWindow.prototype[method]=function(){};
globalThis.startupErrors=[];
process.on('unhandledRejection',error=>globalThis.startupErrors.push(String(error?.stack||error)));
app.on('web-contents-created',(_event,contents)=>{
 contents.on('preload-error',(_event,path,error)=>globalThis.startupErrors.push('PRELOAD '+path+' '+String(error?.stack||error)));
 contents.on('console-message',(_event,level,message)=>{if(level>=2)globalThis.startupErrors.push(message)});
});
await import(${JSON.stringify(new URL("../../out/main/index.js", import.meta.url).href)});
`,
);
let application;
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_DATA_DIR: data,
    YOMNI_STARTUP_PROFILE: "1",
    ELECTRON_RENDERER_URL:
      (process.env.YOMNI_STARTUP_RENDERER_URL ??
        process.env.YOMNI_STARTUP_RENDERER_URL) ||
      "",
    YOMNI_CONFIG: "",
    YOMNI_DEFAULT_CONFIG: join(root, "config/default.yml"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  application = await _electron.launch({
    executablePath: require("electron"),
    args: [bootstrap],
    env,
    timeout: 30000,
  });
  const processErrors = [];
  application
    .process()
    .stderr?.on("data", (chunk) => processErrors.push(String(chunk)));
  const pages = [];
  application.on("window", (page) => {
    page.on("pageerror", (error) =>
      pages.push({ url: page.url(), error: error.stack }),
    );
  });
  let page = await application.firstWindow();
  page.on("pageerror", (error) =>
    pages.push({ url: page.url(), error: error.stack }),
  );
  page.setDefaultTimeout(15000);
  if (page.url().endsWith("#account")) {
    await expect(page.locator(".account-login")).toBeVisible();
    await page.evaluate(() =>
      window.yomni.userAccounts.setup({
        username: "startup-fixture",
        displayName: "Startup fixture",
        password: "startup-fixture-123456",
      }),
    );
  }
  await expect
    .poll(
      () =>
        application
          .windows()
          .some((page) => !page.isClosed() && !page.url().endsWith("#account")),
      { timeout: 30000 },
    )
    .toBe(true);
  page = application
    .windows()
    .find((page) => !page.isClosed() && !page.url().endsWith("#account"));
  page.setDefaultTimeout(15000);
  await expect(page.locator(".window-titlebar")).toBeVisible();
  await expect(page.locator(".workspace")).toBeVisible();
  await page.screenshot({ path: join(temporary, "workspace.png") });
  const projectId = JSON.parse(
    await readFile(join(data, "projects.json"), "utf8"),
  ).activeId;
  const account = JSON.parse(
    await readFile(join(data, "user-accounts.json"), "utf8"),
  ).users[0].id;
  const sessionId = randomUUID();
  const messageId = randomUUID();
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const html =
    '<div id="startup-visualization">Restored visualization</div><button id="startup-button" onclick="this.textContent=\'Working\'">Test interaction</button>';
  const now = new Date().toISOString();
  const created = new Date(now);
  const container = join(
    data,
    "plugin-storage/yomni.visualize/artifacts",
    String(created.getFullYear()),
    String(created.getMonth() + 1).padStart(2, "0"),
    String(created.getDate()).padStart(2, "0"),
    sessionId,
  );
  const sourcePath = join(container, "sources/startup-visualization.html");
  const directory = join(container, "snapshots");
  const revision = join(
    directory,
    digest(JSON.stringify([sourcePath, html])) + ".html",
  );
  await mkdir(directory, { recursive: true });
  await writeFile(revision, html);
  await writeFile(
    revision + ".source.json",
    JSON.stringify({ sourcePath, projectId, sessionId }),
  );
  const content = `visualize${JSON.stringify({ path: revision, title: "Startup visualization" })}`;
  await mkdir(join(data, "sessions/conversations"), { recursive: true });
  await writeFile(
    join(data, "sessions/conversations", sessionId + ".json"),
    JSON.stringify({
      id: sessionId,
      projectId,
      title: "Restored visualization startup",
      createdAt: now,
      updatedAt: now,
      messages: [{ id: messageId, role: "assistant", content, createdAt: now }],
    }),
  );
  await page.evaluate(
    ({ account, projectId, sessionId }) => {
      localStorage.setItem(`yomni:workspace-scope:${account}`, projectId);
      localStorage.setItem(
        `yomni:last-conversation:${JSON.stringify([account, projectId])}`,
        sessionId,
      );
    },
    { account, projectId, sessionId },
  );
  const imagePath = join(
    data,
    "plugin-storage",
    "example.resources",
    "artifacts",
    String(created.getFullYear()),
    String(created.getMonth() + 1).padStart(2, "0"),
    String(created.getDate()).padStart(2, "0"),
    sessionId,
    "resources",
    randomUUID(),
    "result.png",
  );
  const imageBytes = await readFile(join(root, "assets/yomni.png"));
  await mkdir(join(imagePath, ".."), { recursive: true });
  await writeFile(imagePath, imageBytes);
  await writeFile(
    join(imagePath, "..", "metadata.json"),
    JSON.stringify({
      owner: "example.resources",
      projectId,
      sessionId,
      name: "result.png",
      mimeType: "image/png",
    }),
  );
  await application.close();
  application = await _electron.launch({
    executablePath: require("electron"),
    args: [bootstrap],
    env,
    timeout: 30000,
  });
  page = await application.firstWindow();
  page.setDefaultTimeout(20000);
  await expect(page.locator(".workspace")).toBeVisible();
  const restoredImage = await page.evaluate(
    ({ projectId, sessionId, imagePath }) =>
      window.yomni.attachments.localImage(projectId, sessionId, imagePath),
    { projectId, sessionId, imagePath },
  );
  if (!restoredImage?.startsWith("data:image/png;base64,"))
    throw new Error("Generic session image IPC failed");
  const deniedImage = await page.evaluate(
    async ({ projectId, sessionId, imagePath }) => {
      try {
        await window.yomni.attachments.localImage(
          projectId,
          sessionId,
          imagePath,
        );
        return false;
      } catch {
        return true;
      }
    },
    { projectId, sessionId: randomUUID(), imagePath },
  );
  if (!deniedImage) throw new Error("Cross-session resource image accepted");
  const restored = page.frameLocator('iframe[title="Startup visualization"]');
  await expect(restored.locator("#startup-visualization")).toHaveText(
    "Restored visualization",
  );
  await restored.locator("#startup-button").dispatchEvent("click");
  await expect(restored.locator("#startup-button")).toHaveText("Working");
  await page.screenshot({
    path: join(temporary, "restored-visualization.png"),
  });
  await restored.locator("#startup-visualization").evaluate(async () => {
    await window.openai.setWidgetState({ modelContent: { day: 1 } });
  });
  const branch = await page.evaluate(
    ({ sessionId, projectId, messageId }) =>
      window.yomni.conversations.fork(sessionId, projectId, messageId),
    { sessionId, projectId, messageId },
  );
  await page.evaluate(
    ({ account, projectId, id }) => {
      localStorage.setItem(
        `yomni:last-conversation:${JSON.stringify([account, projectId])}`,
        id,
      );
    },
    { account, projectId, id: branch.id },
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  const inherited = page.frameLocator('iframe[title="Startup visualization"]');
  await expect(inherited.locator("#startup-visualization")).toBeVisible();
  expect(
    await inherited
      .locator("#startup-visualization")
      .evaluate(() => window.openai.widgetState),
  ).toEqual({ modelContent: { day: 1 }, privateContent: null });
  await inherited.locator("#startup-visualization").evaluate(async () => {
    await window.openai.setWidgetState({ modelContent: { day: 2 } });
  });
  expect(JSON.parse(await readFile(revision + ".state.json", "utf8"))).toEqual({
    modelContent: { day: 1 },
    privateContent: null,
  });
  await page.reload();
  await expect(inherited.locator("#startup-visualization")).toBeVisible();
  expect(
    await inherited
      .locator("#startup-visualization")
      .evaluate(() => window.openai.widgetState),
  ).toEqual({ modelContent: { day: 2 }, privateContent: null });
  await page.screenshot({
    path: join(temporary, "branched-visualization.png"),
  });
  console.log("Full application startup passed:", page.url(), temporary);
} catch (error) {
  const diagnostics = {
    error: String(error?.stack || error),
    native: application
      ? await application
          .evaluate(() => globalThis.startupErrors)
          .catch(() => [])
      : [],
    windows: application
      ? await Promise.all(
          application.windows().map(async (page) => ({
            url: page.url(),
            state: await page
              .evaluate(() => ({
                ready: document.readyState,
                root: document.querySelector("#root")?.innerHTML.slice(0, 500),
                yomni: typeof window.yomni,
              }))
              .catch((e) => String(e)),
          })),
        )
      : [],
  };
  await writeFile(
    join(temporary, "failure.json"),
    JSON.stringify(diagnostics, null, 2),
  );
  console.log(JSON.stringify(diagnostics, null, 2));
  throw error;
} finally {
  await application?.close();
}
