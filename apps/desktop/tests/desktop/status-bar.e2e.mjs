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
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60_000,
  });
  app.process().stderr.on("data", (data) => {
    void appendFile(join(artifacts, "stderr.log"), data);
  });
  page = await workbenchPage(app);
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  const bar = page.getByRole("contentinfo", { name: "Status bar" });
  const remote = bar.getByRole("button", {
    name: /Remote connections.*0 hosts/,
  });
  await expect(remote).toBeVisible({ timeout: 45_000 });
  const workspaceCall = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  await expect(
    bar.getByRole("button", { name: "Open a project to use Terminal" }),
  ).toBeDisabled();
  const project = join(artifacts, "project");
  await mkdir(project);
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
      .filter({ hasText: label })
      .click();
    await page.keyboard.press("Escape");
  };
  const capture = async (filename) => {
    await page.waitForTimeout(400);
    const path = join(artifacts, `${filename}.png`);
    await page.screenshot({ path, animations: "disabled" });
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
      await expect(icon).toHaveCSS("animation-name", "yomni-refresh-spin");
      const readAngle = () =>
        icon.evaluate((element) => getComputedStyle(element).transform);
      const angle = await readAngle();
      await expect
        .poll(readAngle)
        .not.toBe(angle);
    }
    await expect(button).toBeEnabled();
    await expect(button).not.toHaveAttribute("aria-busy", "true");
    await expect(icon).toHaveCSS("animation-name", "none");
  };
  await resizeNativeWorkbench(app, page, 1240, 820);
  await selectModel("First Codex");
  const first = bar.getByRole("button", { name: /Codex.*39%/ });
  await expect(first).toBeVisible();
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
  const refreshQuota = bar.getByRole("button", { name: "Refresh quota" });
  await checkRefresh(refreshQuota);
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
  await checkRefresh(refreshQuota, { reducedMotion: true });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await workspaceCall("appearance", "setMode", { mode: "dark" });
  await resizeNativeWorkbench(app, page, 760, 700);
  await expect(
    bar.getByRole("button", { name: "Terminal", exact: true }),
  ).toBeVisible();
  await expect(remote).toBeVisible();
  await expect
    .poll(() =>
      bar.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.left < 1 &&
          Math.abs(rect.right - innerWidth) <= 1 &&
          [...element.children].every(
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
  await bar.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect(
    page.locator(".panel-region-bottom").getByRole("tab", { name: "Terminal" }),
  ).toBeVisible();
  await expect(page.locator(".panel-region-bottom .xterm-screen")).toBeVisible({
    timeout: 20_000,
  });
  await bar.getByRole("button", { name: /Prevent sleep.*Idle/ }).click();
  await page
    .getByRole("combobox", { name: "Prevent idle sleep while agents work" })
    .click();
  await page.getByRole("option", { name: "Off", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: /Prevent sleep.*Off/ })).toBeVisible();
  await remote.click();
  await expect(
    page.getByRole("heading", { name: "Remote connections", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify({ passed: true, screenshots, errors }, null, 2),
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
