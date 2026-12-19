import { createRequire } from "node:module";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp, readFile, readdir, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { parse, stringify } from "yaml";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
import { randomUUID, createHash } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const hostRoot = resolve(import.meta.dirname, "../..");
process.chdir(hostRoot);
const data = await mkdtemp(join(tmpdir(), "yomni-review-host-"));
const artifacts = resolve("artifacts/desktop/git-review-host");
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
const config = parse(await readFile("config/default.yml", "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(data, "config.yml");
await writeFile(configPath, stringify(config));
// Keep package receipts and the shipped snapshot intact. The source build
// under test is an independent development plugin in the isolated root.
const shipped = await prepareBundledPlugins();
const bundled = join(data, "plugins");
const directory = join(bundled, "git");
await mkdir(directory, { recursive: true });
for (const item of await readdir(shipped, { withFileTypes: true })) {
  if (item.name === "git" || (!item.isDirectory() && !item.isSymbolicLink())) continue;
  await symlink(await realpath(join(shipped, item.name)), join(bundled, item.name),
    process.platform === "win32" ? "junction" : "dir");
}
const source = resolve(process.env.YOMNI_TEST_REVIEW_DIRECTORY ?? "../../plugins/git");
for (const asset of ["dist", "yomni-manifest.json", "package.json"])
  await cp(join(source, asset), join(directory, asset), { recursive: true });
const sourceRequire = createRequire(join(source, "package.json"));
for (const dependency of Object.keys(sourceRequire("./package.json").dependencies ?? {})) {
  const from = dirname(sourceRequire.resolve(dependency + "/package.json"));
  await cp(from, join(directory, "node_modules", dependency), { recursive: true });
}
const sizes = await Promise.all(["message-host.js", "host.js"].map(async file =>
  (await readFile(join(directory, "dist/ui", file), "utf8")).length));
const now = new Date().toISOString(), runId = "fixture-turn";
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

const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_DEFAULT_CONFIG: configPath,
  YOMNI_PLUGINS_DIR: bundled,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_DEV_PRODUCTION_DATA;
let app, page;
const errors = [];
try {
  app = await electron.launch({ args: [resolve("tests/desktop/bootstrap.mjs")], cwd: hostRoot, env });
  page = await workbenchPage(app);
  await resizeNativeWorkbench(app, page, 1400, 850);
  await page.bringToFront();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("requestfailed", (request) => {
    if (request.url().startsWith("yomni-application:") && !request.failure()?.errorText.includes("ERR_ABORTED"))
      errors.push(request.url());
  });
  const call = (alias, method, input = {}) =>
    nativeContributionCall(page, ["yomni.app-shell.workspace"], alias, method, input);
  const write = (method, ...args) => call("workflowWrite", method, { args });
  await expect(page.getByRole("textbox", { name: /^(Message|消息)$/ })).toBeEditable({ timeout: 45000 });
  const debuggerSession = await page.context().newCDPSession(page);
  const modules = new Set();
  debuggerSession.on("Debugger.scriptParsed", ({ url, length }) => {
    if (url.startsWith("blob:")) modules.add(length);
  });
  await debuggerSession.send("Debugger.enable");
  await call("projectOperations", "importDirectory", { path: workspace, displayName: "Review project" });
  const project = (await call("projects", "list")).items.find(({ path }) => path === workspace);
  const { id } = await write("create", project.id);
  await write("update", id, { title: "Review host fixture" });
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  const captureDirectory = join(
    data,
    "data/plugins/storage/yomni.git/turn-changes",
    digest(id),
  );
  await mkdir(captureDirectory, { recursive: true });
  await writeFile(
    join(captureDirectory, digest(runId) + ".json"),
    JSON.stringify({
      projectId: project.id,
      sessionId: id,
      runId,
      files: capturedFiles,
      added: 1536,
      removed: 0,
    }),
  );
  const messages = [
    { id: randomUUID(), role: "user", content: "Review files", createdAt: now },
    {
      id: randomUUID(),
      role: "assistant",
      content: "Review fixture",
      createdAt: now,
      uiAttachments: [
        {
          owner: "yomni.git",
          id: "yomni.git.panel",
          resource: JSON.stringify({ runId }),
        },
      ],
    },
  ];
  for (const message of messages) await write("appendMessage", id, message, project.id);
  await page.locator(`.app-sidebar [data-sidebar-session="${id}"]`).filter({ visible: true }).last().click();
  const rows = page.locator(".turn-changes-file");
  const popup = page.locator(".turn-changes-preview-popover");
  await expect(rows).toHaveCount(3);
  expect(modules.has(sizes[0])).toBe(true);
  expect(modules.has(sizes[1])).toBe(false);
  await rows.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  expect(modules.has(sizes[1])).toBe(true);
  await debuggerSession.detach();
  await page.waitForTimeout(1000);
  await expect(popup).toContainText("file0line0");
  await page.screenshot({ path: join(artifacts, "message-hover.png") });
  await page.keyboard.press("Escape");
  await rows.nth(1).click();
  await expect(rows.nth(1)).toBeEnabled();
  const panel = page.locator(".review-app");
  await expect(panel).toHaveCount(1);
  await expect(page.locator(".panel-region-right .panel-tab")).toHaveCount(1);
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
  await expect(page.getByRole("menuitem", { name: "未提交", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await rows.first().hover();
  await page.waitForTimeout(600);
  await expect(popup).toHaveCount(0);
  await rows.nth(2).click();
  const third = panel.locator(
    '.review-retained:not([inert]) .review-section[data-file="three.ts"]',
  );
  await expect.poll(() => third.evaluate(offset)).toBeLessThan(12);
  await expect(page.locator(".panel-region-right .panel-tab")).toHaveCount(1);
  await expect(third.locator(".review-diff")).toContainText("file2line0");
  await page.waitForTimeout(700);
  await expect(third.locator(".review-diff")).toContainText("file2line0");
  await page.screenshot({ path: join(artifacts, "message-navigation.png") });
  const reviewTab = page.locator(".panel-region-right .panel-tab").filter({ hasText: "轮次 ·" });
  for (let attempt = 0; attempt < 2; attempt++) {
    const reviewRow = await third.elementHandle();
    await third.getByRole("button", { name: "打开文件", exact: true }).click();

    await expect(page.locator(".panel-region-right .panel-tab")).toHaveCount(2);
    await expect(
      page.locator(
        ".panel-region-right .file-manager-root .file-editor-pane:not([hidden]) .editor-host:visible",
      ),
    ).toContainText("file2line0");
    // Do not let an eventual locator assertion mask an empty first frame.
    // Parking can suspend the plugin, but its visible diff must stay measured.
    const parked = await reviewRow.evaluate((row) => {
      const host = row.getRootNode().host;
      const parking = host.closest("[data-panel-parking]");
      const code = row.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]");
      return {
        inert: !!parking?.inert,
        clipped: !!parking && !parking.offsetWidth && !parking.offsetHeight &&
          getComputedStyle(parking).overflow === "clip",
        measured: row.offsetWidth > 0 && !!code?.offsetHeight,
      };
    });
    expect(parked).toEqual({ inert: true, clipped: true, measured: true });
    const firstFrame = reviewRow.evaluate(async (row) => {
      const limit = performance.now() + 4000;
      while (performance.now() < limit) {
        await new Promise(requestAnimationFrame);
        if (row.getRootNode().host?.closest("[data-panel-target]") &&
            row.checkVisibility({ visibilityProperty: true })) {
          const body = row.querySelector("diffs-container")?.shadowRoot;
          return !!body?.querySelector("[data-line]")?.offsetHeight &&
            body.querySelector("code")?.innerText.includes("file2line0");
        }
      }
      return false;
    });
    await reviewTab.click();
    expect(await firstFrame).toBe(true);
    await reviewRow.dispose();
    await expect.poll(() => third.evaluate(offset)).toBeLessThan(12);
    await expect(third.locator(".review-diff")).toContainText("file2line0");
    await expect(
      third.getByRole("button", { name: "打开文件", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await expect(third.locator(".review-diff")).toContainText("file2line0");
  }
  await page.screenshot({ path: join(artifacts, "return-from-file.png") });
  await page
    .locator(".panel-region-right .panel-tab")
    .filter({ hasNotText: "轮次 ·" })
    .getByRole("button", { name: /关闭|Close/ })
    .click();
  await page
    .locator(".panel-region-right .panel-tab")
    .getByRole("button", { name: /关闭|Close/ })
    .click();
  await expect(panel).toHaveCount(0);
  await rows.first().hover();
  await expect(popup).toBeVisible();
  await expect(popup).toContainText("file0line0");
  expect(errors).toEqual([]);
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
