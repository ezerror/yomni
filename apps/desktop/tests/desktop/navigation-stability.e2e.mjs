import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(host);
const artifacts = join(
  host,
  "artifacts/desktop",
  `navigation-stability-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const plugins =
  (process.env.YOMNI_E2E_PLUGINS ?? process.env.PAL_E2E_PLUGINS) ||
  (await prepareBundledPlugins());
const result = {
  artifacts,
  passed: false,
  cases: [],
  directoryChanges: [],
  pageErrors: [],
};
const logs = [];
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["pal.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function move(id, sidebar) {
  const entry = page.locator(`[data-workbench-id="${id}"]`);
  const already = await entry.evaluate(
    (node) => !!node.closest(".app-sidebar-workbenches"),
  );
  if (already === sidebar) return;
  await entry.click({ button: "right" });
  await page
    .getByRole("menuitem", {
      name: sidebar ? "移到新对话下方" : "移回左侧按钮栏",
      exact: true,
    })
    .click();
  await expect
    .poll(() =>
      entry.evaluate((node) => !!node.closest(".app-sidebar-workbenches")),
    )
    .toBe(sidebar);
}
async function showProject(project) {
  await page.keyboard.press("Escape");
  await page.mouse.move(600, 80);
  const tree = page.locator(`.project-tree[data-project-id="${project.id}"]`);
  if (
    !(await tree
      .locator(`[data-sidebar-session="${project.session}"]`)
      .isVisible())
  )
    await tree.locator(".project-select").press("Enter");
  await expect(
    tree.locator(`[data-sidebar-session="${project.session}"]`),
  ).toBeVisible();
  await page.waitForTimeout(400);
  return tree;
}
async function capture(name) {
  await page.waitForTimeout(650);
  await page.screenshot({ path: join(artifacts, `${name}.png`) });
}
async function observe(name, action) {
  // Observe both committed DOM changes and painted frames: a fast response must
  // not hide an intermediate empty navigation directory from the regression.
  await page.evaluate(() => {
    const read = () => {
      const layout = document.querySelector(".application-layout");
      const rail = layout.querySelector(".activity-bar");
      const sidebar = layout.querySelector(".mu-chat-app-sidebar");
      const visible = (node) =>
        !!node &&
        getComputedStyle(node).visibility !== "hidden" &&
        node.getBoundingClientRect().width > 1;
      const newChat = layout.querySelector(
        ".app-sidebar-new:not([data-workbench-id])",
      );
      const controls = [
        newChat,
        ...layout.querySelectorAll(
          ".activity-bar-footer button, .app-sidebar-navigation-footer button",
        ),
      ].filter(Boolean);
      return {
        merged: layout.classList.contains("navigation-merged"),
        docked: layout.classList.contains("navigation-docked"),
        rail: visible(rail),
        railWidth: rail?.getBoundingClientRect().width ?? 0,
        sidebar: visible(sidebar),
        sidebarWidth: sidebar?.getBoundingClientRect().width ?? 0,
        controls: controls.map((node) => {
          const css = getComputedStyle(node);
          const bounds = node.getBoundingClientRect();
          return {
            label:
              node === newChat
                ? "new-chat"
                : node.getAttribute("aria-label") || node.textContent.trim(),
            visible: visible(node),
            opacity: css.opacity,
            color: css.color,
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            icon: [...node.querySelectorAll("svg")].map(
              (icon) => icon.innerHTML,
            ),
          };
        }),
        entries: [...layout.querySelectorAll("[data-workbench-id]")]
          .map((node) => ({
            id: node.dataset.workbenchId,
            side: !!node.closest(".app-sidebar-workbenches"),
            visible: visible(node),
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      };
    };
    const baseline = read();
    const probe = {
      baseline,
      frames: 0,
      mutations: 0,
      busyActivations: 0,
      changes: [],
      running: true,
    };
    globalThis.__navigationProbe = probe;
    const sample = () => {
      const pendingNewChat = document.querySelector(
        '.app-sidebar-new[aria-disabled="true"]',
      );
      if (pendingNewChat && probe.busyActivations === 0) {
        probe.busyActivations++;
        pendingNewChat.focus();
        pendingNewChat.click();
      }
      const value = read();
      if (
        JSON.stringify(value) !== JSON.stringify(baseline) &&
        probe.changes.length < 24
      )
        probe.changes.push(value);
    };
    const observer = new MutationObserver(() => {
      probe.mutations++;
      sample();
    });
    observer.observe(document.querySelector(".application-layout"), {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-disabled"],
    });
    probe.stop = () => {
      probe.running = false;
      observer.disconnect();
    };
    const frame = () => {
      if (!probe.running) return;
      probe.frames++;
      sample();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await action();
  await page.waitForTimeout(1000);
  const observation = await page.evaluate(() => {
    const probe = globalThis.__navigationProbe;
    probe.stop();
    const { stop, running, ...value } = probe;
    return value;
  });
  result.cases.push({ name, ...observation });
  if (observation.changes.length) await capture(`${name}-failure`);
  assert.ok(observation.frames > 0, `${name}: observed painted frames`);
  if (
    !(
      process.env.YOMNI_NAV_RECORD_CONTROLS ??
      process.env.PAL_NAV_RECORD_CONTROLS
    )
  )
    assert.deepEqual(
      observation.changes,
      [],
      `${name}: navigation changed during conversation navigation`,
    );
}
try {
  const env = {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_PLUGINS_DIR: plugins,
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
    YOMNI_DEFAULT_CONFIG: join(host, "config/default.yml"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (data) => logs.push(String(data)));
  app.on("window", (target) =>
    target.on("pageerror", (error) => result.pageErrors.push(error.message)),
  );
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  await prepareAccount(page);
  await expect(page.locator(".application-layout")).toBeVisible();
  const window = await app.browserWindow(page);
  await window.evaluate((window) => window.setSize(1280, 900));
  const projectPath = join(artifacts, "second-project");
  await mkdir(projectPath);
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Navigation project B",
  });
  const projects = (await call("projects", "list")).items.slice(0, 2);
  assert.equal(projects.length, 2);
  for (const [index, project] of projects.entries()) {
    const conversation = await call("workflowWrite", "create", {
      args: [project.id],
    });
    project.session = conversation.id;
    await call("workflowWrite", "update", {
      args: [conversation.id, { title: `Navigation chat ${index + 1}` }],
    });
    await call("workflowWrite", "appendUiMessage", {
      args: [
        conversation.id,
        project.id,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: "Local navigation fixture.",
          createdAt: new Date().toISOString(),
        },
      ],
    });
  }
  await page.waitForTimeout(1000);
  for (const project of projects) await showProject(project);
  await page
    .locator(
      `.project-tree[data-project-id="${projects[0].id}"] [data-sidebar-session="${projects[0].session}"]`,
    )
    .click();
  await page.waitForTimeout(1000);
  const ids = await page
    .locator("[data-workbench-id]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.workbenchId).sort(),
    );
  assert.ok(ids.length > 3, "Real bundled workbenches are available");
  const layouts =
    (process.env.YOMNI_NAV_LIFECYCLE_ONLY ?? process.env.PAL_NAV_LIFECYCLE_ONLY)
      ? []
      : (process.env.YOMNI_NAV_BASELINE ?? process.env.PAL_NAV_BASELINE)
        ? [
            (process.env.YOMNI_NAV_BASELINE ?? process.env.PAL_NAV_BASELINE) ===
            "1"
              ? "rail"
              : (process.env.YOMNI_NAV_BASELINE ??
                process.env.PAL_NAV_BASELINE),
          ]
        : ["rail", "mixed", "merged"];
  for (const layout of layouts) {
    for (const id of ids)
      await move(
        id,
        layout === "merged" ||
          (layout === "mixed" && ["plugins", "connectors"].includes(id)),
      );
    for (const theme of (process.env.YOMNI_NAV_BASELINE ??
    process.env.PAL_NAV_BASELINE)
      ? ["light"]
      : ["light", "dark"]) {
      await page.getByRole("button", { name: "账户菜单", exact: true }).click();
      await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
      await page
        .getByRole("menuitem", { name: "明暗模式", exact: true })
        .hover();
      await page
        .getByRole("menuitem", {
          name: theme === "light" ? "浅色" : "深色",
          exact: true,
        })
        .click();
      for (const width of (process.env.YOMNI_NAV_BASELINE ??
      process.env.PAL_NAV_BASELINE)
        ? [1280]
        : [1280, 900]) {
        await window.evaluate(
          (window, width) => window.setSize(width, 900),
          width,
        );
        await page.waitForTimeout(650);
        for (const project of projects) await showProject(project);
        const prefix = `${layout}-${theme}-${width}`;
        await page
          .locator(
            `.project-tree[data-project-id="${projects[0].id}"] [data-sidebar-session="${projects[0].session}"]`,
          )
          .click();
        await page.waitForTimeout(650);
        await observe(`${prefix}-new-chat`, async () => {
          await page
            .locator(
              `.project-tree[data-project-id="${projects[0].id}"] .project-new`,
            )
            .click();
          await expect(
            page.locator(".workspace.new-conversation"),
          ).toBeVisible();
        });
        await observe(`${prefix}-existing-chat`, async () => {
          await page
            .locator(
              `.project-tree[data-project-id="${projects[0].id}"] [data-sidebar-session="${projects[0].session}"]`,
            )
            .click();
          await expect(page.locator(".workspace")).toContainText(
            "Local navigation fixture.",
          );
        });
        await observe(`${prefix}-other-project`, async () => {
          await page
            .locator(
              `.project-tree[data-project-id="${projects[1].id}"] [data-sidebar-session="${projects[1].session}"]`,
            )
            .click();
          await expect(page.locator(".workspace")).toContainText(
            "Local navigation fixture.",
          );
        });
        await observe(`${prefix}-other-project-draft`, async () => {
          await page
            .locator(
              `.project-tree[data-project-id="${projects[0].id}"] .project-new`,
            )
            .click();
          await expect(
            page.locator(".workspace.new-conversation"),
          ).toBeVisible();
        });
        await capture(prefix);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
      }
    }
  }
  if (
    process.env.YOMNI_NAV_RECORD_CONTROLS ??
    process.env.PAL_NAV_RECORD_CONTROLS
  )
    assert.ok(
      result.cases.every((item) => item.changes.length === 0),
      "Baseline controls changed during chat navigation",
    );
  const entryId = "pal.knowledge.workbench";
  assert.ok(ids.includes(entryId), "The real knowledge workbench is available");
  for (const enabled of [false, true]) {
    const preparation = await call("pluginManagement", "prepareEnable", {
      id: "pal.knowledge",
      enabled,
    });
    await call("pluginManagement", "setEnabled", {
      id: "pal.knowledge",
      enabled,
      ...(preparation?.token ? { token: preparation.token } : {}),
    });
    await expect(page.locator(`[data-workbench-id="${entryId}"]`)).toHaveCount(
      enabled ? 1 : 0,
    );
    for (const id of ids.filter((id) => id !== entryId))
      await expect(page.locator(`[data-workbench-id="${id}"]`)).toHaveCount(1);
    result.directoryChanges.push({ owner: "pal.knowledge", enabled });
  }
  await capture("directory-restored");
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  if (app) {
    const closed = app.waitForEvent("close", { timeout: 10000 });
    void call("application", "quit").catch(() => {});
    await closed.catch(() => app.process().kill());
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "native.log"), logs.join(""));
  console.log(
    JSON.stringify(
      {
        artifacts,
        passed: result.passed,
        cases: result.cases.length,
        directoryChanges: result.directoryChanges,
        error: result.error,
        pageErrors: result.pageErrors,
      },
      null,
      2,
    ),
  );
}
