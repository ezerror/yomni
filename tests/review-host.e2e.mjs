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
const bundled = await prepareBundledPlugins(["pal.git"], join(data, "bundle"));
await mkdir(join(data, "plugins"));
await cp(join(bundled, "git"), join(data, "plugins/git"), { recursive: true });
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
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "pal.git",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "pal.git",
      null,
      true,
      ticket.value.token,
    );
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
  await page
    .locator(".panel-tab")
    .getByRole("button", { name: /关闭|Close/ })
    .click();
  await expect(panel).toHaveCount(0);
  await rows.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  expect(errors).toEqual([]);
  console.log(
    "PASS: real Electron IPC, captured diff hover, fixed tab reuse, explicit file expansion and scrolling, visible Git scope menu, panel lifecycle and preview restoration",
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
