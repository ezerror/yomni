import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-extensions-"));
const artifacts = resolve("artifacts/desktop/extensions");
await mkdir(artifacts, { recursive: true });
const skill = join(data, "SKILL.md");
await writeFile(
  skill,
  "---\nname: 代码审查\ndescription: 检查代码分层、边界与错误处理。\n---\n先阅读修改，再审查边界。\n",
);
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  assert.equal(
    await page.evaluate(async () => {
      const project = (await window.modera.projects.list()).activeId;
      const result = await window.modera.plugins.setEnabled(
        "modera.terminal",
        project,
        true,
      );
      return result.ok === false && result.error.code === "INVALID_STATE";
    }),
    true,
  );
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const nav = page.locator(".settings-nav");
  await expect(nav.locator("button")).toHaveCount(3);
  await expect(nav.locator("button").first()).toContainText("通用");
  await expect(
    page.locator(".settings-content").getByRole("button", { name: "模型" }),
  ).toHaveCount(0);
  await nav.getByRole("button", { name: "插件", exact: true }).click();
  await expect(page.locator(".extension-row")).toHaveCount(4);
  const terminal = page
    .locator(".extension-row")
    .filter({ hasText: "执行构建" });
  await terminal.getByRole("switch").click();
  const trust = page.getByRole("dialog", { name: "启用 终端？" });
  await expect(trust).toBeVisible();
  await expect(trust).toContainText("运行本机命令和程序");
  await expect(
    trust.getByRole("button", { name: "取消", exact: true }).last(),
  ).toBeFocused();
  await page.screenshot({ path: join(artifacts, "plugin-trust.png") });
  await page.keyboard.press("Escape");
  await expect(terminal.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await terminal.getByRole("switch").click();
  await trust.getByRole("button", { name: "信任并启用" }).click();
  await expect(terminal.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page
    .locator(".extension-row-main")
    .filter({ hasText: "文件系统" })
    .click();
  await expect(page.locator(".extension-detail")).toContainText(
    "filesystem_read",
  );
  await expect(page.locator(".extension-detail")).toContainText("SKILL");
  await page.screenshot({ path: join(artifacts, "plugin-detail.png") });
  await page.locator(".extension-back").click();
  await page.locator(".extension-search input").fill("待办");
  await expect(page.locator(".extension-row")).toHaveCount(1);
  await page.locator(".extension-search input").fill("");
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, skill);
  await page.locator(".extension-add > button").click();
  await page
    .locator(".extension-add-menu button")
    .filter({ hasText: "SKILL.md" })
    .click();
  await expect(page.locator(".extension-row")).toHaveCount(5);
  const skillRow = page
    .locator(".extension-row")
    .filter({ hasText: "代码审查" });
  await skillRow.getByRole("switch").click();
  await expect(skillRow.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await skillRow.locator(".extension-row-main").click();
  await expect(page.locator(".capability-row").first()).toContainText(
    "代码审查",
  );
  await page.screenshot({ path: join(artifacts, "skill-detail.png") });
  await page.locator(".extension-back").click();
  await page.locator(".extension-add > button").click();
  await page
    .locator(".extension-add-menu button")
    .filter({ hasText: "MCP" })
    .click();
  await page.locator(".extension-form input").first().fill("文档服务");
  await page
    .locator(".extension-form input[type=url]")
    .fill("https://example.com/mcp");
  await page.locator(".extension-form button").click();
  await expect(page.locator(".extension-row")).toHaveCount(6);
  await page.screenshot({ path: join(artifacts, "list.png") });
  await nav.locator("button").first().click();
  await page.locator(".general-settings select").selectOption("en");
  await nav.getByRole("button", { name: "Plugins", exact: true }).click();
  await page
    .locator(".extension-row-main")
    .filter({ hasText: "Filesystem" })
    .click();
  await expect(page.locator(".extension-detail")).toContainText(
    "Read file or directory",
  );
  await expect(page.locator(".extension-detail")).toContainText(
    "Read project files",
  );
  await page.screenshot({ path: join(artifacts, "detail-en.png") });
  assert.deepEqual(errors, []);
  console.log(
    "Extension UI passed: navigation, search, static tool catalog, Skill import/enable, MCP registration.",
  );
} finally {
  await app?.close();
  await rm(data, { recursive: true, force: true });
}
