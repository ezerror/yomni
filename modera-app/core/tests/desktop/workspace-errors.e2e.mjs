import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { bundledPluginPath } from "./bundled-plugins.mjs";
import assert from "node:assert/strict";

const root = await mkdtemp(join(tmpdir(), "modera-workspace-error-ui-"));
const data = join(root, "profile");
const project = join(root, "project");
const moved = join(root, "renamed");
const artifacts = resolve("artifacts/desktop/workspace-errors");
await mkdir(data);
await mkdir(project);
await mkdir(artifacts, { recursive: true });
await writeFile(join(project, "recovered.txt"), "Recovered project\n");
await rename(project, moved);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "fixture",
    items: [
      {
        id: "default",
        name: "Default",
        path: join(data, "workspace"),
        source: "builtin",
      },
      {
        id: "fixture",
        name: "Missing project",
        path: project,
        source: "local",
      },
    ],
  }),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_DATA_DIR: data,
  MODERA_PLUGINS_DIR: bundledPluginPath(""),
  MODERA_TRUSTED_CORE_PLUGINS_DIR: bundledPluginPath(""),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: ["--disable-gpu", resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => !!window.modera?.plugins);
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate(async () => {
    for (const id of ["modera.file-manager", "modera.terminal"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) throw Error(JSON.stringify(ticket));
      const result = await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
      if (!result.ok) throw Error(JSON.stringify(result));
    }
    const selected = await window.modera.projects.select("fixture");
    if (!selected.ok) throw Error(JSON.stringify(selected));
  });
  await page.locator(".composer-project-trigger").click();
  await page
    .locator(".composer-project-options")
    .getByRole("button", { name: "Missing project", exact: true })
    .click();
  await expect(page.locator(".composer-project-trigger")).toContainText(
    "Missing project",
  );
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher button")
    .filter({ hasText: /文件管理器|File Manager/ })
    .click();
  const guest = async (ending) => {
    let found;
    await expect
      .poll(() => {
        found = app
          .context()
          .pages()
          .find(
            (candidate) =>
              candidate.url().startsWith("df-plugin-ui://") &&
              candidate.url().endsWith(ending),
          );
        return !!found;
      })
      .toBe(true);
    return found;
  };
  const files = await guest("index.html");
  await expect(files.locator(".tree-error")).toContainText("ENOENT");
  await expect(files.locator(".tree-titlebar")).toBeVisible();
  await expect(
    files.getByPlaceholder(/按文件名搜索|Search file names/),
  ).toBeVisible();
  await expect(files.locator(".workspace nav")).toBeVisible();
  await expect(page.locator(".operation-error-card")).toHaveCount(0);
  await expect
    .poll(() => files.evaluate(() => innerWidth))
    .toBeGreaterThan(100);
  await files.screenshot({ path: join(artifacts, "file-manager-missing.png") });
  await page.getByRole("button", { name: "新建面板", exact: true }).click();
  let menu;
  await expect
    .poll(() => {
      menu = app
        .context()
        .pages()
        .find((candidate) => candidate.url().endsWith("menu.html"));
      return !!menu;
    })
    .toBe(true);
  await menu.getByRole("menuitem", { name: /终端|Terminal/ }).click();
  const terminal = await guest("terminal.html");
  await expect(terminal.locator(".xterm")).toBeVisible();
  await expect(terminal.locator(".terminal-retry")).toBeVisible();
  const startupError = await terminal.evaluate(
    async () => (await window.moderaPlugin.snapshot()).view.data.startupError,
  );
  assert.match(startupError, /ENOENT|not.*directory|不存在/i);
  await expect
    .poll(() => terminal.evaluate(() => innerWidth))
    .toBeGreaterThan(100);
  await terminal.screenshot({ path: join(artifacts, "terminal-missing.png") });
  await app.evaluate(({ dialog }, replacement) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [replacement],
    });
  }, moved);
  const result = await page.evaluate(async () => {
    const result = await window.modera.projects.relocate("fixture");
    if (result.ok && result.value) {
      window.dispatchEvent(
        new CustomEvent("modera:project-directory-change", {
          detail: "fixture",
        }),
      );
      window.dispatchEvent(new Event("modera:project-change"));
    }
    return result;
  });
  assert.deepEqual(result, { ok: true, value: true });
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.modera.projects.list())).items.find(
          (item) => item.id === "fixture",
        ).path,
    )
    .toBe(moved);
  await expect.poll(() => terminal.isClosed()).toBe(true);
  const recoveredTerminal = await guest("terminal.html");
  await expect(recoveredTerminal.locator(".xterm")).toBeVisible();
  await expect(recoveredTerminal.locator(".terminal-retry")).toHaveCount(0);
  await expect(async () => {
    await recoveredTerminal.screenshot({
      path: join(artifacts, "terminal-recovered.png"),
    });
  }).toPass({ timeout: 5000 });
  await page.getByRole("tab", { name: /文件管理器|File Manager/ }).click();
  await expect.poll(() => files.isClosed()).toBe(true);
  const recoveredFiles = await guest("index.html");
  await expect(recoveredFiles.locator(".tree-error")).toHaveCount(0);
  await expect(recoveredFiles.locator(".tree")).toContainText("recovered.txt");
  await expect(async () => {
    await recoveredFiles.screenshot({
      path: join(artifacts, "file-manager-recovered.png"),
    });
  }).toPass({ timeout: 5000 });
  console.log(
    "PASS: file manager and terminal remain mounted on missing paths; relocating the original project restores both tools.",
  );
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
