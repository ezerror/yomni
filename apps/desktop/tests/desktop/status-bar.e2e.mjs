import { _electron as electron, expect } from "@playwright/test";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(host, "artifacts/desktop", `status-bar-${Date.now()}`);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const mock = await readFile(
  join(host, "../../plugins/model-cli/tests/fixtures/mock-codex.cjs"),
  "utf8",
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_TEST_QUOTA_REFRESH_DELAY_MS: "900",
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_CONFIG;
const screenshots = [];
const errors = [];
let app, page;
async function launch() {
  const next = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60_000,
  });
  next.process().stderr.on("data", (data) => {
    void appendFile(join(artifacts, "stderr.log"), data);
  });
  return next;
}
try {
  app = await launch();
  page = await workbenchPage(app);
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => {
    localStorage.setItem("yomni.locale", "en");
    localStorage.setItem(
      "yomni.slot-layout.status-bar.end.v1",
      JSON.stringify([
        { id: "yomni.plugin-manager.tasks-status", placement: "hidden" },
      ]),
    );
  });
  await page.reload();
  const bar = page.getByRole("contentinfo", { name: "Status bar" });
  const remote = bar.getByRole("button", {
    name: /Remote connections.*0 hosts/,
  });
  await expect(remote).toBeVisible({ timeout: 45_000 });
  const tasksEntry = bar.getByRole("button", {
    name: "Background tasks",
    exact: true,
  });
  const usageEntry = bar.getByRole("button", {
    name: "Model usage",
    exact: true,
  });
  const sidebarFooter = page.locator(".yomni-chat-sidebar-footer");
  await expect(tasksEntry).toBeVisible();
  await expect(usageEntry).toBeVisible();
  const updateEntry = bar.locator('[data-action-id="yomni.updates.entry"]');
  await expect(updateEntry).toHaveCSS("display", "none");
  await expect(sidebarFooter).toBeAttached();
  await expect(
    sidebarFooter.getByRole("button", {
      name: /Background tasks|Model usage|Application updates/i,
    }),
  ).toHaveCount(0);
  const workspaceCall = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const terminalStatus = bar.locator(
    '[data-action-id="yomni.terminal.status-bar"]',
  );
  await expect(terminalStatus).toHaveCount(0);
  await remote.press("Enter");
  const remoteHosts = page.getByRole("dialog", { name: "Remote hosts" });
  await expect(
    remoteHosts.getByRole("button", { name: "Manage remote hosts" }),
  ).toBeVisible();
  await expect(remoteHosts).toBeFocused();
  await remoteHosts.press("Escape");
  await expect(remoteHosts).toBeHidden();
  await expect(remote).toBeFocused();
  const project = join(artifacts, "project");
  await mkdir(project);
  await writeFile(join(project, "sample.txt"), "1234567890");
  await workspaceCall("projectOperations", "importDirectory", {
    path: project,
    displayName: "Status bar project",
  });
  const projects = await workspaceCall("projects", "list", {});
  const projectId = projects.items.find(
    (item) => item.name === "Status bar project",
  )?.id;
  if (!projectId) throw new Error("The fixture project was not registered");
  await workspaceCall("projectOperations", "select", { id: projectId });
  const fixtures = [
    { slug: "first", label: "First Codex", percent: 39 },
    { slug: "second", label: "Second Codex", percent: 71 },
  ];
  for (const { slug, label, percent } of fixtures) {
    const script = join(artifacts, `${slug}.cjs`);
    await writeFile(
      script,
      mock.replace("usedPercent: 39", `usedPercent: ${percent}`),
    );
    await workspaceCall("connectionOperations", "save", {
      name: label,
      adapterId: "codex",
      executable: script,
      authentication: "cli",
      models: ["fixture"],
      enabled: true,
    });
  }
  await page.reload();
  await expect(bar).toBeVisible({ timeout: 45_000 });
  const picker = page.locator(".composer .yomni-model-trigger");
  const menu = page.locator(".yomni-model-selector-card");
  const selectModel = async (label) => {
    await expect(picker).toBeVisible();
    if ((await picker.getAttribute("aria-expanded")) !== "true")
      await picker.click();
    await menu
      .locator('button[data-model-id$="/fixture"]')
      .and(menu.getByRole("button", { name: new RegExp(label) }))
      .click();
    await page.keyboard.press("Escape");
  };
  const capture = async (filename, target = page) => {
    await page.waitForTimeout(400);
    const path = join(artifacts, `${filename}.png`);
    await target.screenshot({ path, animations: "disabled" });
    screenshots.push(path);
  };
  const checkRefresh = async (
    button,
    { reducedMotion = false, useKeyboard = false } = {},
  ) => {
    await expect(button).toBeEnabled();
    const icon = button.locator("svg");
    await expect(icon).toHaveCount(1);
    await expect(icon).toHaveCSS("animation-name", "none");
    const width = await button.evaluate((element) => element.offsetWidth);
    if (useKeyboard) await button.press("Enter");
    else await button.click();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toBeDisabled();
    await expect(icon).toHaveCount(1);
    expect(await button.evaluate((element) => element.offsetWidth)).toBe(width);
    if (reducedMotion) {
      await expect(icon).toHaveCSS("animation-name", "none");
    } else {
      await expect(icon).toHaveCSS("animation-name", "studio-spin");
      const readAngle = () =>
        icon.evaluate((element) => getComputedStyle(element).transform);
      const angle = await readAngle();
      await expect.poll(readAngle).not.toBe(angle);
    }
    await expect(button).toBeEnabled();
    await expect(button).not.toHaveAttribute("aria-busy", "true");
    await expect(icon).toHaveCSS("animation-name", "none");
  };
  await workspaceCall("appearance", "setMode", { mode: "light" });
  await resizeNativeWorkbench(app, page, 1240, 820);
  await selectModel("First Codex");
  const first = bar.getByRole("button", { name: /Codex.*39%/ });
  const moreStatusItems = bar.getByRole("button", {
    name: "More status items",
    exact: true,
  });
  await expect(first).toBeVisible();
  await expect(
    bar.getByRole("button", { name: /^(Refresh quota|Refresh usage)$/ }),
  ).toHaveCount(0);
  await expect(remote).toBeVisible();
  await expect(moreStatusItems).toHaveCount(0);
  await capture("light-status-bar");
  await usageEntry.press("Enter");
  const modelUsage = page.getByRole("dialog", {
    name: "Model usage",
    exact: true,
  });
  await expect(
    modelUsage.getByText("Total tokens", { exact: true }),
  ).toBeVisible();
  await capture("light-model-usage");
  const usageCard = await modelUsage.boundingBox();
  expect(usageCard).not.toBeNull();
  await modelUsage.press("Escape");
  await expect(usageEntry).toBeFocused();
  await first.press("Enter");
  await expect(page.locator(".yomni-status-bar-popover")).toBeVisible();
  await expect(page.locator(".yomni-status-bar-popover")).toContainText(
    "fixture@example.test",
  );
  const accountRefresh = page
    .locator(".yomni-status-bar-popover")
    .getByRole("button", { name: "Refresh account" });
  await checkRefresh(accountRefresh, { useKeyboard: true });
  await capture("light-quota");
  await page.keyboard.press("Escape");
  await expect(page.locator(".yomni-status-bar-popover")).toHaveCount(0);
  await selectModel("Second Codex");
  await expect(first).toHaveCount(0);
  const second = bar.getByRole("button", { name: /Codex.*71%/ });
  await expect(second).toBeVisible();
  await second.press("Enter");
  await checkRefresh(accountRefresh);
  await expect(second).toBeVisible();
  await expect
    .poll(
      async () =>
        (await readFile(join(artifacts, "second.jsonl"), "utf8"))
          .split("\n")
          .filter((line) => line.includes("account/rateLimits/read")).length,
    )
    .toBeGreaterThanOrEqual(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await checkRefresh(accountRefresh, { reducedMotion: true });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("Escape");
  await expect(page.locator(".yomni-status-bar-popover")).toHaveCount(0);
  await workspaceCall("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 700);
  await expect(terminalStatus).toHaveCount(0);
  await expect(remote).toBeVisible();
  await expect
    .poll(() =>
      bar.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const menu = document.querySelector(".window-titlebar");
        const start = menu ? menu.getBoundingClientRect().right + 4 : 0;
        return (
          Math.abs(rect.left - start) <= 1 &&
          Math.abs(rect.right - innerWidth) <= 1 &&
          [...element.querySelectorAll(".yomni-status-bar-items")].every(
            (group) => group.scrollWidth <= group.clientWidth + 1,
          )
        );
      }),
    )
    .toBe(true);
  await second.click();
  await expect(page.locator(".yomni-status-bar-popover")).toBeVisible();
  await checkRefresh(accountRefresh);
  await capture("dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.locator(".yomni-status-bar-popover")).toHaveCount(0);
  await page
    .getByRole("button", {
      name: /^(Toggle bottom panel|Toggle terminal drawer)$/,
    })
    .click();
  await expect(
    page.locator(".panel-region-bottom").getByRole("tab", { name: "Terminal" }),
  ).toBeVisible();
  await expect(page.locator(".panel-region-bottom .xterm-screen")).toBeVisible({
    timeout: 20_000,
  });
  const wakeButton = (mode, activity) =>
    bar.getByRole("button", {
      name: `Keep computer awake · ${mode} · ${activity}`,
      exact: true,
    });
  const wakeMenu = page.getByRole("menu", {
    name: "Keep computer awake",
    exact: true,
  });
  const powerChoice = (name) =>
    wakeMenu.getByRole("menuitem", { name, exact: true });
  await wakeButton("Agent", "Inactive").press("Enter");
  await expect(powerChoice("On")).toBeFocused();
  await expect(powerChoice("Agent")).toHaveAttribute("aria-current", "true");
  await expect(powerChoice("On")).toContainText(
    "Keep awake while Yomni is open",
  );
  await expect(
    page.getByText("Agent · Inactive", { exact: true }),
  ).toBeVisible();
  await capture("dark-narrow-power-menu");
  const powerCard = await page.locator(".yomni-work-power-menu").boundingBox();
  expect(powerCard).not.toBeNull();
  expect(usageCard.width).toBeCloseTo(powerCard.width, 0);
  await powerChoice("On").press("ArrowDown");
  await expect(powerChoice("Agent")).toBeFocused();
  await powerChoice("Agent").press("ArrowUp");
  await expect(powerChoice("On")).toBeFocused();
  await powerChoice("On").press("Enter");
  const awake = wakeButton("On", "Active");
  await expect(awake).toHaveAttribute("data-status-active", "true");
  await expect(awake.locator(".yomni-work-power-dot")).toBeVisible();

  await awake.click();
  await powerChoice("Agent").click();
  await expect(wakeButton("Agent", "Inactive")).toBeVisible();
  await wakeButton("Agent", "Inactive").click();
  await powerChoice("Off").click();
  await expect(wakeButton("Off", "Inactive")).toBeVisible();

  const resourceButton = bar.getByRole("button", {
    name: "Resource Manager",
    exact: true,
  });
  await resourceButton.press("Enter");
  const resourceManager = page.getByRole("dialog", {
    name: "Resource Manager",
  });
  const resourceTable = resourceManager.getByRole("table");
  const resourceLayout = () =>
    resourceTable.evaluate((table) => ({
      width: table.closest('[role="dialog"]').offsetWidth,
      overflow:
        table.parentElement.scrollWidth - table.parentElement.clientWidth,
    }));
  const trends = resourceManager.getByRole("img", { name: /Memory trend/i });
  await expect(resourceTable).toBeVisible({ timeout: 20_000 });
  const narrowResource = await resourceLayout();
  expect(narrowResource.width).toBeLessThanOrEqual(356);
  expect(narrowResource.overflow).toBeLessThanOrEqual(1);
  await expect(resourceTable.getByRole("columnheader")).toHaveCount(3);
  await expect(trends).toHaveCount(0);
  const memoryOverview = resourceManager.getByLabel("Measured memory", {
    exact: true,
  });
  await expect(memoryOverview).toContainText("Yomni");
  // This fixture opens one terminal and no agent process.
  await expect(memoryOverview).not.toContainText("Agent");
  await expect(memoryOverview.locator(".yomni-resource-total strong")).toHaveText(
    /\d+(?:[.,]\d+)?\s*(?:MB|GB)/,
  );
  await expect(memoryOverview.locator("circle[data-kind]")).toHaveCount(2);
  await expect(memoryOverview).toContainText("Terminal");
  const resourceGroups = resourceTable.locator("tbody");
  const application = resourceTable
    .locator("tbody.yomni-resource-application")
    .getByRole("row")
    .first();
  await expect(application.getByRole("cell").nth(1)).toHaveText(
    /\d+\s*(?:MB|GB)/,
  );
  await expect(application.getByRole("cell").first()).toHaveText(
    /\d+(?:[.,]\d+)?%/,
    { timeout: 25_000 },
  );
  const projectGroup = resourceTable.getByRole("button", {
    name: /^Status bar project(?: \/ .+)?$/,
  });
  const openTerminal = page.getByRole("button", {
    name: "Open terminal",
    exact: true,
  });
  const terminalRow = resourceTable
    .getByRole("row")
    .filter({ has: openTerminal });
  await expect(projectGroup).toHaveAttribute("aria-expanded", "true");
  await expect(terminalRow).toBeVisible();
  await expect(resourceGroups.first()).toContainText("Status bar project");
  await expect(resourceGroups.last()).toHaveClass(
    /\byomni-resource-application\b/,
  );
  const terminalName = (
    await terminalRow.getByRole("rowheader").innerText()
  ).trim();
  await projectGroup.press("Enter");
  await expect(projectGroup).toHaveAttribute("aria-expanded", "false");
  await expect(terminalRow).not.toBeVisible();
  await projectGroup.press("Enter");
  await expect(terminalRow).toBeVisible();
  const sortName = resourceTable.getByRole("button", {
    name: "Name",
    exact: true,
  });
  const sortCpu = resourceTable.getByRole("button", {
    name: "CPU",
    exact: true,
  });
  const cpuHeader = resourceTable.getByRole("columnheader", { name: "CPU" });
  await sortName.click();
  await expect(
    resourceTable.getByRole("columnheader", { name: "Name" }),
  ).toHaveAttribute("aria-sort", "ascending");
  await sortCpu.click();
  await expect(cpuHeader).toHaveAttribute("aria-sort", "descending");
  await sortCpu.click();
  await expect(cpuHeader).toHaveAttribute("aria-sort", "ascending");
  await sortCpu.click();
  await resourceManager
    .getByRole("button", { name: "Scan", exact: true })
    .click();
  await expect(resourceManager.getByText("Workspace storage 10 B")).toBeVisible(
    { timeout: 20_000 },
  );
  await capture("dark-narrow-resource-manager");
  await resourceManager.getByRole("tab", { name: /Local terminals/ }).click();
  const localTerminals = resourceManager.getByRole("tabpanel", {
    name: /Local terminals/,
  });
  await expect(
    localTerminals.getByRole("row").filter({ has: openTerminal }),
  ).toContainText(terminalName);
  await capture("dark-narrow-local-terminals", resourceManager);
  await resourceManager
    .getByRole("tab", { name: "Resources", exact: true })
    .click();
  await expect(terminalRow).toBeVisible();

  await resizeNativeWorkbench(app, page, 1240, 820);
  await workspaceCall("appearance", "setMode", { mode: "light" });
  const wideResource = await resourceLayout();
  expect(wideResource.width).toBeGreaterThanOrEqual(404);
  expect(wideResource.width).toBeLessThanOrEqual(408);
  expect(wideResource.overflow).toBeLessThanOrEqual(1);
  await expect(trends).toHaveCount(2, { timeout: 25_000 });
  await capture("light-wide-resource-history", resourceManager);
  const metricColumnEdges = () =>
    terminalRow
      .getByRole("cell")
      .evaluateAll((cells) =>
        cells.map((cell) => cell.getBoundingClientRect().right),
      );
  const edgesBeforeHover = await metricColumnEdges();
  await terminalRow.hover();
  expect(await metricColumnEdges()).toEqual(edgesBeforeHover);
  await workspaceCall("appearance", "setMode", { mode: "dark" });
  await capture("dark-wide-resource-history", resourceManager);
  await resizeNativeWorkbench(app, page, 760, 700);
  await expect(trends).toHaveCount(0);
  await terminalRow.hover();
  await terminalRow
    .getByRole("button", { name: "Open terminal", exact: true })
    .click();
  await expect(resourceButton).toHaveAttribute("aria-expanded", "false");
  await expect(resourceManager).toHaveCount(0);
  await expect(
    page.locator(".yomni-resource-manager:popover-open:not([inert])"),
  ).toHaveCount(0);
  await resourceButton.click();
  await terminalRow.hover();
  await terminalRow
    .getByRole("button", { name: "Close terminal", exact: true })
    .click();
  const closeTerminal = page.getByRole("dialog", {
    name: "Close this terminal?",
  });
  await expect(closeTerminal).toBeVisible();
  await closeTerminal
    .getByRole("button", { name: "Close terminal", exact: true })
    .click();
  await expect(closeTerminal).toHaveCount(0);
  await expect(page.locator(".panel-region-bottom .xterm-screen")).toHaveCount(
    0,
  );
  await resourceButton.click();
  await expect(resourceTable).toBeVisible();
  await expect(
    resourceTable.getByRole("rowheader", { name: terminalName, exact: true }),
  ).toHaveCount(0, { timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(resourceManager).toHaveCount(0);

  await expect(tasksEntry).toBeVisible();
  await expect(usageEntry).toBeVisible();
  const editStatusBar = page.getByRole("menuitem", {
    name: "Edit status bar",
    exact: true,
  });
  await resourceButton.press("Shift+F10");
  await expect(editStatusBar).toBeFocused();
  await editStatusBar.press("Escape");
  await expect(editStatusBar).toHaveCount(0);
  await expect(resourceButton).toBeFocused();
  await resourceButton.click({ button: "right" });
  await expect(editStatusBar).toBeVisible();
  await capture("dark-narrow-status-bar-context-menu");
  const [barBounds, editBounds] = await Promise.all([
    bar.boundingBox(),
    editStatusBar.boundingBox(),
  ]);
  expect(barBounds.y - (editBounds.y + editBounds.height)).toBeLessThan(24);
  await editStatusBar.click();
  const statusEditor = page.getByRole("dialog", {
    name: "Edit status bar",
    exact: true,
  });
  await statusEditor.getByRole("tab", { name: "Right", exact: true }).click();
  const taskPlacement = statusEditor
    .locator(".yomni-overflow-action-edit-row")
    .filter({
      hasText: "Background tasks",
    });
  await expect(
    taskPlacement.getByRole("button", { name: "Hide" }),
  ).toHaveAttribute("aria-pressed", "false");
  await taskPlacement.getByRole("button", { name: "Pin" }).click();
  await statusEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(tasksEntry).toBeVisible();
  await tasksEntry.press("Enter");
  const taskCenter = page.getByRole("dialog", {
    name: "Background tasks",
    exact: true,
  });
  await expect(taskCenter).toBeVisible();
  await expect(taskCenter).toBeFocused();
  await capture("dark-narrow-background-tasks");
  const tasksCard = await taskCenter.boundingBox();
  expect(tasksCard).not.toBeNull();
  expect(tasksCard.width).toBeCloseTo(powerCard.width, 0);
  expect(tasksCard.height).toBeLessThan(powerCard.height);
  await taskCenter.press("Escape");
  await expect(taskCenter).toHaveCount(0);
  await page.reload();
  await expect(tasksEntry).toBeVisible({ timeout: 30_000 });
  await workspaceCall("appearance", "setMode", { mode: "light" });
  await resourceButton.click();
  await expect(resourceTable).toBeVisible();
  await capture("light-resource-manager");
  await page.keyboard.press("Escape");
  await expect(resourceManager).toHaveCount(0);

  const powerOff = wakeButton("Off", "Inactive");
  await powerOff.press("Enter");
  await expect(powerChoice("Off")).toHaveAttribute("aria-current", "true");
  await capture("light-power-menu");
  await powerChoice("On").press("Escape");
  await expect(powerOff).toBeFocused();

  await remote.click();
  await remoteHosts.getByRole("button", { name: "Manage remote hosts" }).click();
  await expect(
    page.getByRole("heading", { name: "Remote connections", exact: true }),
  ).toBeVisible();

  await app.close();
  app = await launch();
  page = await workbenchPage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  const restartedBar = page.getByRole("contentinfo", { name: "Status bar" });
  await expect(
    restartedBar.getByRole("button", { name: "Background tasks", exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    restartedBar.getByRole("button", { name: "Model usage", exact: true }),
  ).toBeVisible();
  await expect(
    restartedBar.getByRole("button", {
      name: "Keep computer awake · Off · Inactive",
      exact: true,
    }),
  ).toBeVisible();
  const constrainedBar = await page.addStyleTag({
    content:
      ".yomni-status-bar-content { grid-template-columns: minmax(0, 1fr) 116px; }",
  });
  const restartedMore = restartedBar.getByRole("button", {
    name: "More status items",
    exact: true,
  });
  await restartedMore.press("Enter");
  const overflow = page.getByRole("dialog", { name: "More status items" });
  await expect(overflow.getByRole("button").first()).toBeVisible();
  await overflow.press("Escape");
  await constrainedBar.evaluate((style) => style.remove());
  await expect(restartedMore).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("yomni.locale", "zh-CN"));
  await page.reload();
  const localizedBar = page.getByRole("contentinfo", { name: "状态栏" });
  await localizedBar
    .getByRole("button", { name: "资源管理器", exact: true })
    .click();
  const localizedResource = page.getByRole("dialog", { name: "资源管理器" });
  await expect(localizedResource.getByRole("table")).toBeVisible();
  await expect(localizedResource.getByLabel("已测量内存")).toBeVisible();
  await capture("zh-light-resource-manager");
  await page.keyboard.press("Escape");
  await localizedBar
    .getByRole("button", { name: /防止电脑休眠.*关闭/ })
    .press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "关闭", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await capture("zh-light-power-menu");
  await page.keyboard.press("Escape");
  await localizedBar
    .getByRole("button", { name: "模型用量", exact: true })
    .click();
  const localizedUsage = page.getByRole("dialog", {
    name: "模型用量",
    exact: true,
  });
  await expect(
    localizedUsage.getByText("Token 总量", { exact: true }),
  ).toBeVisible();
  await capture("zh-light-model-usage");
  await localizedUsage
    .getByRole("button", { name: "打开用量统计", exact: true })
    .click();
  await expect(page.locator(".studio-crumb")).toContainText("用量统计");
  const navigation = page.getByRole("button", { name: "设置导航", exact: true });
  if (await navigation.isVisible()) await navigation.click();
  await expect(
    page.getByRole("button", { name: "用量统计", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(
      {
        passed: true,
        screenshots,
        errors,
        statusCardWidths: {
          power: powerCard.width,
          usage: usageCard.width,
          tasks: tasksCard.width,
        },
        resourceLayout: { narrow: narrowResource, wide: wideResource },
      },
      null,
      2,
    ),
  );
  console.log(artifacts);
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
}
