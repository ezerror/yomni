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
  await page.keyboard.press("Escape");

  // Two different sessions with the same kind of panel must never share a
  // view or its scroll state. The first visible frame must still have code.
  const sidebarRow = (owner) => page.locator(
    '.app-sidebar [data-sidebar-session="' + owner + '"]',
  ).filter({ visible: true }).last();
  const dock = page.locator(".panel-region-right:not([data-hidden]):visible").first();
  const shown = dock.locator(".panel-content:not([hidden]) .review-main").first();
  const sessions = [];
  for (const title of ["First workspace review", "Second workspace review"]) {
    const { id: owner } = await write("create", project.id);
    await write("update", owner, { title });
    await write("appendMessage", owner, {
      id: randomUUID(), role: "user", content: title, createdAt: new Date().toISOString(),
    }, project.id);
    await sidebarRow(owner).click();
    // The outgoing workspace remains interactive until the new editor is
    // ready. Set up this session's dock only after the handoff.
    await expect(page.locator(
      '.conversation-pane[data-conversation-visible="true"][data-conversation-id="' + owner + '"]',
    )).toBeVisible();
    const toggle = page.getByRole("button", { name: /^(Toggle sidebar panel|切换侧栏)$/ }).last();
    if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
    await dock.locator(".yomni-panel-dock-launcher-item")
      .filter({ hasText: /^(变更审查|Changes|Review)/ }).first().click();
    await expect(shown.locator("diffs-container [data-line] span").first()).toBeVisible();
    sessions.push({ owner, viewport: await shown.elementHandle() });
  }
  for (const [step, { owner, viewport }] of [...sessions, ...sessions].entries()) {
    const dormant = await viewport.evaluate((node) => {
      const slot = node.getRootNode().host.closest("[data-panel-standby], [data-panel-parking]");
      return {
        inert: !!slot?.inert,
        hidden: !!slot && !slot.checkVisibility({ visibilityProperty: true }) &&
          (slot.hasAttribute("data-panel-standby")
            ? getComputedStyle(slot).opacity === "0" && !node.checkVisibility({ opacityProperty: true })
            : !slot.offsetWidth && !slot.offsetHeight && getComputedStyle(slot).overflow === "clip"),
        measured: node.offsetWidth > 0 && node.offsetHeight > 0,
        standby: !!slot?.hasAttribute("data-panel-standby"),
      };
    });
    expect(dormant).toMatchObject({ inert: true, hidden: true, measured: true });
    // The first session parked before the other even had a dock.
    if (step > 0) expect(dormant.standby).toBe(true);
    const firstFrame = viewport.evaluate((node) => new Promise((resolve) => {
      const limit = performance.now() + 5000;
      const sample = () => {
        if (!node.isConnected || performance.now() > limit) return resolve(false);
        if (!node.getRootNode().host?.closest("[data-panel-target]") ||
            !node.checkVisibility({ visibilityProperty: true })) return requestAnimationFrame(sample);
        const content = node.querySelector("diffs-container")?.shadowRoot;
        resolve(!!content?.querySelector("[data-line] span")?.getClientRects().length);
      };
      requestAnimationFrame(sample);
    }));
    await sidebarRow(owner).click();
    await expect(shown).toBeVisible();
    expect(await firstFrame).toBe(true);
    expect(await shown.evaluate((current, prior) => current === prior, viewport)).toBe(true);
  }
  await page.screenshot({ path: join(artifacts, "retained-sessions.png") });
  // No timeout-based locator here: the frame immediately after a large
  // wheel step must already contain code where the user is looking.
  const box = await shown.boundingBox();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.68);
  await shown.evaluate((node) => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const firstScroll = shown.evaluate((node) => new Promise((resolve) => {
    const before = node.scrollTop;
    const deadline = performance.now() + 4000;
    function check() {
      if (performance.now() > deadline) return resolve(false);
      if (node.scrollTop < before + 500) return requestAnimationFrame(check);
      const rect = node.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const covered = [...node.querySelectorAll("diffs-container")].some((diff) =>
        [...(diff.shadowRoot?.querySelectorAll("[data-line]") ?? [])].some((line) => {
          const bounds = line.getBoundingClientRect();
          return bounds.top <= center && bounds.bottom >= center;
        }),
      );
      resolve(covered);
    }
    check();
  }));
  await page.mouse.wheel(0, 1500);
  expect(await firstScroll).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "PASS: real Electron IPC, captured diff hover, fixed tab reuse, file expansion and scrolling, scope menu, open via real File Manager and return twice, persistent open buttons and diff, panel lifecycle, preview restoration and first-frame session returns",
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
