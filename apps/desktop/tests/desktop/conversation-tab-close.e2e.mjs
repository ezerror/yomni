import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
await mkdir(join(host, "artifacts/desktop"), { recursive: true });
const artifacts = await mkdtemp(
  join(host, "artifacts/desktop/conversation-tab-close-"),
);
const profile = join(artifacts, "profile");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configPath = join(artifacts, "config.yml");
await writeFile(configPath, stringify(config));
const bundled =
  process.env.YOMNI_E2E_PLUGINS ?? (await prepareBundledPlugins());
const executablePath = process.env.YOMNI_E2E_EXE;
const fault = !executablePath;
const app = await electron.launch({
  ...(executablePath
    ? { executablePath }
    : {
        args: [
          join(host, "tests/desktop/conversation-tab-close-bootstrap.mjs"),
        ],
      }),
  cwd: host,
  env: {
    ...process.env,
    YOMNI_DATA_DIR: profile,
    YOMNI_TEST_DATA: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    ...(bundled
      ? { YOMNI_PLUGINS_DIR: bundled, YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled }
      : {}),
  },
});
try {
  const page = await workbenchPage(app);
  page.setDefaultTimeout(12000);
  const skip = page.getByRole("button", {
    name: /Skip sign-in|Skip login|跳过登录/i,
  });
  await expect(page.locator(".app-sidebar").or(skip).first()).toBeVisible();
  if (await skip.isVisible()) await skip.click();
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  const projectPath = join(artifacts, "project");
  await mkdir(projectPath);
  await call("projectOperations", "importDirectory", {
    path: projectPath,
    displayName: "Tab close regression",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === projectPath,
  );
  if (!project) throw new Error("Test project missing");
  const tree = page.locator(`.project-tree[data-project-id="${project.id}"]`);
  const toggle = tree.locator(".project-select");
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  const start = tree.getByRole("button", { name: /^(新建对话|New conversation)$/ });
  await expect(start).toBeVisible();
  await start.press("Enter");
  await expect(page.locator(".composer-project-trigger:visible").first()).toContainText(
    "Tab close regression",
  );
  const saved = await Promise.all(
    ["Saved discussion one", "Saved discussion two"].map(async (title) => {
      const conversation = await write("create", project.id);
      await write("update", conversation.id, { title });
      await write("appendUiMessage", conversation.id, project.id, {
        id: crypto.randomUUID(),
        role: "assistant",
        content: title + " history is still available.",
        createdAt: new Date().toISOString(),
      });
      return { title, id: conversation.id };
    }),
  );
  const strip = page.locator(".conversation-tabs:visible");
  const tab = (id) => strip.locator(`[data-panel-tab-id="${id}"]`);
  const sidebar = (id) =>
    page.locator(`.app-sidebar [data-sidebar-session="${id}"]:visible`).last();
  const [first, second] = saved;
  await expect(tree.locator(`[data-sidebar-session="${first.id}"]`)).toBeVisible();
  await expect(start).toHaveCount(0);
  const select = async ({ title, id }) => {
    await sidebar(id).click();
    await expect(tab(id).getByRole("tab")).toHaveAttribute(
      "aria-selected",
      "true",
      { timeout: 12000 },
    );
    await expect(
      page.getByText(title + " history is still available.", { exact: true }),
    ).toBeVisible();
  };
  const close = async (id, keyboard = false) => {
    const button = tab(id).locator("[data-panel-tab-close]");
    if (keyboard) {
      await button.focus();
      await button.press("Enter");
    } else await button.click();
    await expect(tab(id)).toHaveCount(0);
    await expect(sidebar(id)).toBeVisible();
  };
  for (const theme of ["light", "dark"]) {
    await nativeServiceCall(page, "appearance", "setMode", { mode: theme });
    await resizeNativeWorkbench(app, page, theme === "dark" ? 760 : 1240, 850);
    if (theme === "dark") {
      await page.getByRole("button", { name: /^(展开侧边栏|Expand sidebar)$/ }).click();
    }
    await select(first);
    await select(second);
    await close(first.id);
    await expect(tab(second.id).getByRole("tab")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await select(first);
    await close(first.id, true);
    await expect(tab(second.id).getByRole("tab")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await close(second.id, true);
    await expect(strip.getByRole("tab")).toHaveCount(0);
    await expect(
      page.locator(".workbench-chat .workspace.new-conversation:visible"),
    ).toBeVisible();
    await page.screenshot({
      path: join(artifacts, "welcome-" + theme + ".png"),
    });
  }
  if (fault) {
    const faultPath = join(artifacts, "fault-project");
    await mkdir(faultPath);
    await call("projectOperations", "importDirectory", {
      path: faultPath,
      displayName: "Neighboring project",
    });
    const neighbor = (await call("projects", "list")).items.find(
      ({ path }) => path === faultPath,
    );
    const target = await write("create", neighbor.id);
    const title = "Neighboring saved discussion";
    await write("update", target.id, { title });
    await write("appendUiMessage", target.id, neighbor.id, {
      id: crypto.randomUUID(),
      role: "assistant",
      content: title + " history is still available.",
      createdAt: new Date().toISOString(),
    });
    await select({ title, id: target.id });
    await select(first);
    const marker = join(profile, "fail-display.txt");
    await writeFile(marker, target.id);
    await tab(first.id).locator("[data-panel-tab-close]").click();
    await expect
      .poll(() =>
        access(marker + ".observed").then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    await expect(tab(first.id)).toHaveCount(0);
    await expect(sidebar(first.id)).toBeVisible();
    await rm(marker);
    await select(first);
    await close(first.id);
  }
  console.log(
    JSON.stringify({
      passed: true,
      themes: ["light", "dark"],
      closes: 6,
      recordsPreserved: 2,
      artifacts,
    }),
  );
} catch (error) {
  console.error("Artifacts:", artifacts);
  const page = app
    .windows()
    .find((candidate) => candidate.url().startsWith("yomni-application:"));
  if (page)
    await page
      .screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 })
      .catch(() => {});
  throw error;
} finally {
  await app.close();
}
