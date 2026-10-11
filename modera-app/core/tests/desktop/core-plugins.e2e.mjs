import { bundledPluginPath } from "./bundled-plugins.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";

const root = await mkdtemp(join(tmpdir(), "modera-core-ui-"));
const data = join(root, "profile"),
  project = join(root, "project");
const artifacts = resolve("artifacts/desktop/core-plugins");
await Promise.all([
  mkdir(data),
  mkdir(project),
  mkdir(artifacts, { recursive: true }),
]);
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: [
      {
        id: "default",
        name: "Plugin acceptance",
        path: project,
        source: "builtin",
      },
    ],
  }),
);
execFileSync("git", ["init"], { cwd: project, windowsHide: true });
await writeFile(join(project, "example.txt"), "Untracked acceptance file\n");
const db = new Database(join(project, "example.sqlite"));
db.exec(
  "CREATE TABLE items(name TEXT, value INTEGER); INSERT INTO items VALUES ('Acceptance row', 42)",
);
db.close();
await writeFile(
  join(data, "system-notifications.json"),
  JSON.stringify({
    revision: 0,
    preferences: {
      desktop: false,
      sound: false,
      doNotDisturb: false,
      mutedSources: [],
    },
    items: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        title: "验收通知",
        body: "数据已保存，可在此查看任务结果。",
        createdAt: new Date().toISOString(),
        read: false,
        projectId: "default",
        source: "fixture",
        sourceLabel: "验收",
        level: "info",
        pending: false,
      },
    ],
  }),
);
await mkdir(join(data, "plugin-storage/modera.scheduler"), { recursive: true });
await writeFile(
  join(data, "plugin-storage/modera.scheduler/schedules.json"),
  JSON.stringify([
    {
      id: "schedule",
      title: "每日项目检查",
      prompt: "查看构建和测试结果，并总结变化。",
      target: {
        projectId: "default",
        sessionId: "00000000-0000-0000-0000-000000000001",
        selection: {
          profileId: "fixture",
          model: "fixture",
          reasoningEffort: "medium",
        },
      },
      nextAt: Date.parse("2099-01-01T00:00:00Z"),
      status: "paused",
      history: [],
    },
  ]),
);
let application;
try {
  application = await electron.launch({
    args: [
      resolve("core/tests/desktop/bootstrap.mjs"),
      "--plugins-dir",
      bundledPluginPath(""),
    ],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      MODERA_DATA_DIR: data,
      MODERA_CONFIG: "",
      MODERA_TRUSTED_CORE_PLUGINS_DIR: "",
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await application.firstWindow();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.modera?.plugins);
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  await page.evaluate(async () => {
    for (const name of [
      "git",
      "database",
      "notifications",
      "scheduler",
      "lsp",
    ]) {
      const id = `modera.${name}`;
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
  });
  const plugins = await page.evaluate(() =>
    window.modera.plugins.list("default"),
  );
  for (const name of ["git", "database", "notifications", "scheduler", "lsp"])
    expect(
      plugins.plugins.find((plugin) => plugin.manifest.id === `modera.${name}`)
        .state,
    ).toBe("active");
  await page.getByRole("button", { name: "切换侧栏", exact: true }).click();
  await page
    .locator(".panel-launcher")
    .getByRole("button", { name: /^Git/ })
    .click();
  await expect(page.locator(".panel-content:visible")).toContainText(
    "example.txt",
  );
  await page.screenshot({ path: join(artifacts, "git.png") });
  async function openPanel(name) {
    await page.getByRole("button", { name: "新建面板", exact: true }).click();
    await page.getByRole("menuitem", { name }).click();
  }
  await openPanel(/数据库/);
  await page
    .getByPlaceholder("项目内路径，例如 data/app.sqlite")
    .fill("example.sqlite");
  await page.getByRole("button", { name: "打开数据库", exact: true }).click();
  await expect(page.locator("table:visible")).toContainText("items");
  await page
    .getByPlaceholder("SELECT * FROM ... LIMIT 50")
    .fill("SELECT * FROM items");
  await page.getByRole("button", { name: "只读查询", exact: true }).click();
  await expect(page.locator("table:visible")).toContainText("Acceptance row");
  await page.screenshot({ path: join(artifacts, "database.png") });
  await page.locator(".notification-entry").click();
  await expect
    .poll(() =>
      application
        .context()
        .pages()
        .some((page) => page.url().endsWith("#notification-overlay")),
    )
    .toBe(true);
  const notices = application
    .context()
    .pages()
    .find((page) => page.url().endsWith("#notification-overlay"));
  await expect(notices.locator(".notification-center")).toContainText(
    "验收通知",
  );
  await notices.getByRole("button", { name: "标为已读", exact: true }).click();
  await expect(
    notices.getByRole("button", { name: "标为已读", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "notifications.png") });
  await notices.getByRole("button", { name: "关闭", exact: true }).click();
  await openPanel(/定时任务/);
  await expect(page.locator(".panel-content:visible")).toContainText(
    "每日项目检查",
  );
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "暂停后续执行", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "暂停后续执行", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "恢复", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "scheduler.png") });
  await page.getByRole("button", { name: "移除计划", exact: true }).click();
  await expect(page.locator(".panel-content:visible")).toContainText(
    "暂无定时任务",
  );
  expect(
    JSON.parse(
      await readFile(
        join(data, "plugin-storage/modera.scheduler/schedules.json"),
        "utf8",
      ),
    ),
  ).toEqual([]);
  expect(errors).toEqual([]);
  console.log(
    "PASS: all five plugins activated; Git, SQLite query, inbox read and scheduler pause/resume/remove verified in desktop UI.",
  );
  console.log("Screenshots: " + artifacts);
} finally {
  await application?.close();
  await rm(root, { recursive: true, force: true });
}
