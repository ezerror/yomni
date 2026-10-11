import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-command-search-"));
await mkdir(join(data, "plugins"));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [resolve("core/tests/desktop/bootstrap.mjs")],
  env,
});
try {
  const page = await app.firstWindow();
  await expect(page.locator(".composer textarea")).toBeVisible();
  await page.evaluate(async () => {
    const created = await window.modera.conversations.create("independent");
    if (!created.ok) throw Error(created.error.message);
    const updated = await window.modera.conversations.update(created.value.id, {
      title: "命令搜索验收对话",
    });
    if (!updated.ok) throw Error(updated.error.message);
  });
  await page.getByRole("button", { name: "搜索对话", exact: true }).click();
  const input = page.getByRole("combobox", { name: "搜索对话或运行命令…" });
  await expect(input).toBeFocused();
  await expect(
    page
      .getByRole("group", { name: "最近对话" })
      .getByRole("option", { name: /命令搜索验收对话/ }),
  ).toBeVisible();
  await input.fill("默认项目");
  await expect(
    page.getByRole("option", { name: /打开项目：默认项目/ }),
  ).toBeVisible();
  await input.fill("搜索验收");
  await page.getByRole("tab", { name: "对话" }).click();
  await expect(
    page.getByRole("option", { name: /命令搜索验收对话/ }),
  ).toBeVisible();
  await page.getByRole("option", { name: /命令搜索验收对话/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".topbar")).toContainText("命令搜索验收对话");
  console.log(
    "PASS: sidebar search opens the command palette and finds a conversation",
    data,
  );
} finally {
  await app.close();
}
