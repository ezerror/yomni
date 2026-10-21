import { createRequire } from "node:module";
const hostRoot = fileURLToPath(
  new URL("../../../modera/modera-app/", import.meta.url),
);
const require = createRequire(join(hostRoot, "package.json"));
const { _electron: electron, expect } = require("@playwright/test");
process.chdir(hostRoot);
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { prepareBundledPlugins } from "../../../modera/tools/bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-review-host-"));
const artifacts = resolve("artifacts/desktop/git-panel-host");
await mkdir(artifacts, { recursive: true });
const workspace = join(data, "workspace");
await mkdir(workspace);
const git = (...args) =>
  execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
git("init", "-b", "main");
git("config", "user.name", "Review fixture");
git("config", "user.email", "fixture@example.invalid");
await writeFile(join(workspace, "help.md"), "# Help\r\nOld text\r\n");
git("add", ".");
git("commit", "-m", "Initial docs");
await writeFile(join(workspace, "help.md"), "# Help\r\nUpdated text\r\n");
const bundled = await prepareBundledPlugins(
  ["pal.git", "pal.file-manager", "pal.terminal"],
  join(data, "bundle"),
);
await mkdir(join(data, "plugins"));
await cp(join(bundled, "git"), join(data, "plugins/git"), { recursive: true });
await cp(join(bundled, "file-manager"), join(data, "plugins/file-manager"), {
  recursive: true,
});
await cp(join(bundled, "terminal"), join(data, "plugins/terminal"), {
  recursive: true,
});
{
  const source = resolve(
    process.env.PAL_TEST_REVIEW_DIRECTORY ?? "../../plugins/pal-git",
  );
  await cp(join(source, "plugin.json"), join(data, "plugins/git/plugin.json"));
  await cp(join(source, "dist"), join(data, "plugins/git/dist"), {
    recursive: true,
  });
}
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Review project",
        source: "local",
        path: workspace,
      },
    ],
  }),
);
const id = randomUUID(),
  now = new Date().toISOString(),
  runId = "fixture-turn";
const session = {
  id,
  projectId: "default",
  title: "Review host fixture",
  createdAt: now,
  updatedAt: now,
  messages: [
    { id: randomUUID(), role: "user", content: "Review files", createdAt: now },
    {
      id: randomUUID(),
      role: "assistant",
      content: "Review fixture",
      createdAt: now,
      uiAttachments: [
        {
          owner: "pal.git",
          id: "pal.git.panel",
          resource: JSON.stringify({ runId }),
        },
      ],
    },
  ],
};
const capturedFiles = ["one.ts", "two.ts", "three.ts"].map((path, i) => ({
  path,
  status: "added",
  added: 512,
  removed: 0,
  before: "",
  after: Array.from(
    { length: 512 },
    (_, n) => `const file${i}line${n} = ${n};\n`,
  ).join(""),
}));
for (const file of capturedFiles)
  await writeFile(join(workspace, file.path), file.after);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const captureDirectory = join(
  data,
  "plugin-storage/pal.git/turn-changes",
  digest(id),
);
await mkdir(captureDirectory, { recursive: true });
await writeFile(
  join(captureDirectory, digest(runId) + ".json"),
  JSON.stringify({
    projectId: "default",
    sessionId: id,
    runId,
    files: capturedFiles,
    added: 1536,
    removed: 0,
  }),
);
await mkdir(join(data, "sessions/conversations"), { recursive: true });
await writeFile(
  join(data, "sessions/conversations", id + ".json"),
  JSON.stringify(session),
);
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify([
    { id, projectId: "default", title: session.title, updatedAt: now },
  ]),
);
// Exercise production IPC and renderer with isolated data and hidden windows.
const bootstrap = join(data, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app,BrowserWindow} from "electron";app.setPath("userData",process.env.MODERA_TEST_DATA);app.on("browser-window-created",(_,window)=>window.webContents.setBackgroundThrottling(false));BrowserWindow.prototype.show=function(){};BrowserWindow.prototype.showInactive=function(){};await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});`,
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  MODERA_CONFIG: "",
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [];
// The current locked File Manager embeds a public stylesheet with these relative
// imports. They already fail before this review fix; keep them reported separately
// so real provider navigation is tested without hiding other resource failures.
const knownFileManagerCss = new Set(
  [
    "menu",
    "capsule-toolbar",
    "panel-tab-strip",
    "scroll-area",
    "tokens",
    "settings-codex",
    "tool-presentation",
    "tooltip",
    "notifications",
    "tasks",
    "chat",
    "agent-results",
    "execution",
    "message-scroller",
    "command-menu",
    "agent-forms",
    "collection",
    "collection-workspace",
  ].map((name) => pathToFileURL(resolve("out/renderer", `${name}.css`)).href),
);
const resourceWarnings = new Set();
try {
  app = await electron.launch({ args: [bootstrap], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  )
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "review-test",
          displayName: "Review test",
          password,
        }),
      randomUUID(),
    );
  await expect
    .poll(() =>
      app.windows().some((p) => p.url().endsWith("/renderer/index.html")),
    )
    .toBe(true);
  page = app.windows().find((p) => p.url().endsWith("/renderer/index.html"));
  // The test windows stay hidden; route focus-gated public dialogs to this fixture.
  await app.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().endsWith("/renderer/index.html"),
    );
    BrowserWindow.getFocusedWindow = () => main;
    main.isFocused = () => true;
  });
  page.setDefaultTimeout(12000);
  page.on("requestfailed", (req) => {
    if (
      knownFileManagerCss.has(req.url()) &&
      req.failure()?.errorText === "net::ERR_FILE_NOT_FOUND"
    )
      resourceWarnings.add(req.url());
    else
      errors.push(`Resource failed: ${req.url()} ${req.failure()?.errorText}`);
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (
      m.text() === "Failed to load resource: net::ERR_FILE_NOT_FOUND" &&
      knownFileManagerCss.has(m.location().url)
    )
      resourceWarnings.add(m.location().url);
    else errors.push(m.text());
  });
  await page.evaluate(async () => {
    for (const id of ["pal.git", "pal.terminal", "pal.file-manager"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  await page
    .locator(".project-row")
    .getByRole("button", { name: "Review project", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: session.title })
    .first()
    .click();
  await page.evaluate(
    (sessionId) =>
      window.modera.plugins.setDefaultProvider({
        capability: "pal.files.open",
        version: 1,
        provider: "pal.file-manager.panel",
        projectId: "default",
        sessionId,
      }),
    id,
  );
  const rows = page.locator(".turn-changes-file");
  const popup = page.locator(".turn-changes-preview-popover");
  await expect(rows).toHaveCount(3);
  await rows.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  await page.waitForTimeout(1000);
  await expect(popup).toContainText("file0line0");
  await page.screenshot({ path: join(artifacts, "message-hover.png") });
  await page.keyboard.press("Escape");
  await rows.nth(1).click();
  await expect(rows.nth(1)).toBeEnabled();
  const panel = page.locator(".review-app");
  await expect(panel).toHaveCount(1);
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  const selected = panel.locator(
    '.review-retained:not([inert]) .review-section[data-file="two.ts"]',
  );
  await expect(selected.locator(".review-diff")).toBeVisible();
  await expect(selected.locator(".review-diff")).toContainText("file1line0");
  const offset = (element) =>
    Math.abs(
      element.getBoundingClientRect().top -
        element.closest(".review-main").getBoundingClientRect().top,
    );
  await expect.poll(() => selected.evaluate(offset)).toBeLessThan(12);
  const scope = panel.getByRole("button", { name: "审查范围", exact: true });
  await expect(scope).toHaveCSS("opacity", "1");
  await scope.click();
  await expect(panel.getByText("未提交", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await rows.first().hover();
  await page.waitForTimeout(600);
  await expect(popup).toHaveCount(0);
  await rows.nth(2).click();
  const third = panel.locator(
    '.review-retained:not([inert]) .review-section[data-file="three.ts"]',
  );
  await expect.poll(() => third.evaluate(offset)).toBeLessThan(12);
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  await expect(third.locator(".review-diff")).toContainText("file2line0");
  await page.waitForTimeout(700);
  await expect(third.locator(".review-diff")).toContainText("file2line0");
  await page.screenshot({ path: join(artifacts, "message-navigation.png") });
  const reviewTab = page.locator(".panel-tab").filter({ hasText: "最近一轮" });
  for (let attempt = 0; attempt < 2; attempt++) {
    await third.getByRole("button", { name: "打开文件", exact: true }).click();
    if (attempt === 0)
      await page.getByRole("button", { name: "始终允许", exact: true }).click();
    await page.waitForTimeout(500);
    await expect(page.locator(".panel-tab")).toHaveCount(2);
    await expect(
      page.locator(
        ".file-manager-root .file-editor-pane:not([hidden]) .editor-host",
      ),
    ).toContainText("file2line0");
    await reviewTab.click();
    await expect(third.locator(".review-diff")).toContainText("file2line0");
    await expect(
      third.getByRole("button", { name: "打开文件", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await expect(third.locator(".review-diff")).toContainText("file2line0");
  }
  await page.screenshot({ path: join(artifacts, "return-from-file.png") });
  await page
    .locator(".panel-tab")
    .filter({ hasNotText: "最近一轮" })
    .getByRole("button", { name: /关闭|Close/ })
    .click();
  await page
    .locator(".panel-tab")
    .getByRole("button", { name: /关闭|Close/ })
    .click();
  await expect(panel).toHaveCount(0);
  await rows.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  expect(errors).toEqual([]);
  if (resourceWarnings.size)
    console.warn(
      "Known File Manager CSS import failures (also reproduced before this fix):",
      [...resourceWarnings],
    );
  console.log(
    "PASS: real Electron IPC, captured diff hover, fixed tab reuse, file expansion and scrolling, scope menu, open via real File Manager and return twice, persistent open buttons and diff, panel lifecycle and preview restoration",
  );
} finally {
  if (errors.length) console.error(errors);
  if (page)
    await page
      .screenshot({ path: join(artifacts, "final.png") })
      .catch(() => {});
  if (app) await app.close();
  console.log("Isolated data: " + data);
}
