import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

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
if (process.env.PAL_TEST_REVIEW_DIRECTORY) {
  const source = resolve(process.env.PAL_TEST_REVIEW_DIRECTORY);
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
  now = new Date().toISOString();
await mkdir(join(data, "sessions/conversations"), { recursive: true });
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
    },
  ],
};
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
// Use the production main/preload/renderer, but isolate data and keep test windows hidden.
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
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /变更审查|Change Review/ })
    .first()
    .click();
  const host = page
    .locator("[data-host-plugin-panel]")
    .filter({ visible: true });
  const trigger = host.getByRole("button", {
    name: /审查范围|Review scope/,
    exact: true,
  });
  await expect(trigger).toBeVisible();
  const projectMenu = page.locator(".project-row .mu-menu-trigger").first();
  await projectMenu.click();
  await expect(page.locator(".mu-menu-panel[role=menu]").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(projectMenu).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await page.waitForTimeout(400);
  const evidence = await host.evaluate((host) => {
    const root = host.shadowRoot,
      button = root.querySelector(".review-scope-menu button"),
      popup = root.querySelector(".mu-popover-morph");
    const ancestors = [];
    for (let el = host; el; el = el.parentElement) {
      const s = getComputedStyle(el);
      ancestors.push({
        class: el.className,
        contain: s.contain,
        containerType: s.containerType,
        transform: s.transform,
        filter: s.filter,
        overflow: s.overflow,
      });
    }
    return {
      expanded: button?.getAttribute("aria-expanded"),
      trigger: button?.getBoundingClientRect().toJSON(),
      popup: popup?.getBoundingClientRect().toJSON(),
      popupStyle: popup
        ? {
            display: getComputedStyle(popup).display,
            opacity: getComputedStyle(popup).opacity,
          }
        : null,
      ancestors,
    };
  });
  await writeFile(
    join(artifacts, "menu-reproduction.json"),
    JSON.stringify({ data, errors, evidence }, null, 2),
  );
  await page.screenshot({ path: join(artifacts, "scope-menu.png") });
  console.log(JSON.stringify(evidence));
  const popup = host.locator(".mu-popover-morph").last();
  await expect(popup).toHaveCSS("opacity", "1");
  expect(await popup.evaluate((node) => node.matches(":popover-open"))).toBe(
    true,
  );
  await expect(popup).toHaveCSS("clip-path", "none");
  await page.screenshot({ path: join(artifacts, "scope-menu-visible.png") });
  const bounds = await popup.boundingBox(),
    viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
    }));
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  await expect(
    host.getByRole("menuitem", { name: /未提交|Uncommitted/, exact: true }),
  ).toBeVisible();
  await host
    .getByRole("menuitem", { name: /未暂存|Unstaged/, exact: true })
    .click();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toContainText(/未暂存|Unstaged/);
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  const options = host.getByRole("button", {
    name: /查看选项|View options/,
    exact: true,
  });
  await options.click();
  const optionsPopup = host.locator(".mu-popover-morph").last();
  await expect(optionsPopup).toHaveCSS("opacity", "1");
  await expect(optionsPopup).toHaveCSS("clip-path", "none");
  expect(
    await optionsPopup.evaluate((node) => node.matches(":popover-open")),
  ).toBe(true);
  const optionsBounds = await optionsPopup.boundingBox();
  expect(optionsBounds.x + optionsBounds.width).toBeLessThanOrEqual(
    viewport.width,
  );
  await page.screenshot({ path: join(artifacts, "options-menu-visible.png") });
  await expect(
    host.getByRole("menuitem", { name: /词级差异|Word diffs/, exact: true }),
  ).toBeVisible();
  await host
    .getByRole("menuitem", {
      name: /忽略空白差异|Ignore whitespace/,
      exact: true,
    })
    .click();
  await expect(options).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await host
    .getByRole("menuitem", { name: /分支|Branches/, exact: true })
    .click();
  await expect(trigger).toContainText(/分支比较|Branch comparison/);
  await expect(host.locator(".review-empty")).toContainText(
    /选择目标分支|Choose a target branch/,
  );
  await host
    .getByRole("button", { name: /选择分支|Choose branch/, exact: true })
    .click();
  await expect(
    host.getByRole("menuitem", {
      name: /没有可选分支|No branches found/,
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  git("branch", "topic");
  await host.getByRole("button", { name: /刷新|Refresh/, exact: true }).click();
  await host
    .getByRole("button", { name: /选择分支|Choose branch/, exact: true })
    .click();
  await host.getByRole("menuitem", { name: "topic", exact: true }).click();
  await expect(host.locator(".review-branch-row")).toContainText("topic");
  await expect(host.locator(".review-empty")).toContainText(
    /没有文件变更|No changed files/,
  );
  expect(errors).toEqual([]);
  console.log(
    "PASS: real Electron host review menus open within the viewport and select; project menu and Escape dismissal work",
  );
} finally {
  if (page)
    await page
      .screenshot({ path: join(artifacts, "final.png") })
      .catch(() => {});
  if (app) await app.close();
  console.log("Isolated data: " + data);
}
