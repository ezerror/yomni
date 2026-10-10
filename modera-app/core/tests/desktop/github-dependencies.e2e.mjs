import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
const evidence = await mkdtemp(resolve("artifacts/github-dependencies-"));
const profile = join(evidence, "profile");
await mkdir(join(profile, "plugin-market"), { recursive: true });
await writeFile(
  join(profile, "plugin-market/source.json"),
  JSON.stringify({ url: "", publicKey: "", autoUpdate: false }),
);
const env = {
  ...process.env,
  MODERA_TEST_DATA: profile,
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "MODERA_PLUGINS_DIR",
  "MODERA_DEFAULT_CONFIG",
  "MODERA_CONFIG",
  "MODERA_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[name];
let app,
  page,
  log = "";
const result = { passed: false, repository: "modera-ai/plugin-kanban" };
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (value) => {
    log += value;
  });
  page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /插件/ })
    .click();
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await page
    .getByRole("textbox", { name: "GitHub 仓库", exact: true })
    .fill(result.repository);
  await page.getByRole("button", { name: "添加到市场", exact: true }).click();
  await expect(page.locator(".market-card")).toHaveCount(1, {
    timeout: 120000,
  });
  await page.screenshot({ path: join(evidence, "market.png") });
  await page.getByRole("button", { name: "下载安装", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("modera.subagents", {
    timeout: 120000,
  });
  await expect(page.getByRole("dialog")).toContainText("modera.interaction", {
    timeout: 120000,
  });
  await page.screenshot({ path: join(evidence, "dependency-plan.png") });
  await page
    .getByRole("button", { name: "确认安装与权限", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "安装完成" }),
  ).toBeVisible({ timeout: 120000 });
  const installed = await page.evaluate(async () => {
    const projects = await window.modera.projects.list();
    return (await window.modera.plugins.list(projects.activeId)).plugins.find(
      (item) => item.manifest.id === "modera.kanban",
    );
  });
  assert.ok(installed?.package);
  assert.equal(installed.package.repository, result.repository);
  assert.equal(installed.state, "inactive");
  assert.equal(installed.granted, true);
  await page.getByRole("button", { name: "检查更新", exact: true }).click();
  await page.screenshot({ path: join(evidence, "installed.png") });
  result.installed = installed;
  result.dependencies = await page.evaluate(async () => {
    const id = (await window.modera.projects.list()).activeId;
    const list = (await window.modera.plugins.list(id)).plugins;
    return list.filter((item) =>
      ["modera.kanban", "modera.subagents", "modera.interaction"].includes(
        item.manifest.id,
      ),
    );
  });
  assert.equal(result.dependencies.length, 3);
  assert.ok(result.dependencies.every((item) => item.granted));
  const enabled = await page.evaluate(async () => {
    const id = (await window.modera.projects.list()).activeId;
    const manifest = (await window.modera.plugins.list(id)).plugins.find(
      (item) => item.manifest.id === "modera.kanban",
    ).manifest;
    const response = await window.modera.plugins.setEnabled(
      "modera.kanban",
      manifest.activationScope === "global" ? null : id,
      true,
    );
    return {
      response,
      plugins: (await window.modera.plugins.list(id)).plugins.filter((item) =>
        ["modera.kanban", "modera.subagents", "modera.interaction"].includes(
          item.manifest.id,
        ),
      ),
    };
  });
  result.enabled = enabled;
  assert.ok(enabled.response.ok, JSON.stringify(enabled.response));
  assert.ok(
    enabled.plugins.every((item) => item.state === "active"),
    JSON.stringify(
      enabled.plugins.map((item) => ({
        id: item.manifest.id,
        state: item.state,
        error: item.error,
      })),
    ),
  );
  await app.close();
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (value) => {
    log += value;
  });
  page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  result.restarted = await page.evaluate(async () => {
    const id = (await window.modera.projects.list()).activeId;
    const plugins = (await window.modera.plugins.list(id)).plugins.filter(
      (item) =>
        ["modera.kanban", "modera.subagents", "modera.interaction"].includes(
          item.manifest.id,
        ),
    );
    const removal = await window.modera.plugins.remove("modera.subagents");
    return { plugins, removal };
  });
  assert.equal(result.restarted.plugins.length, 3);
  assert.ok(
    result.restarted.plugins.every(
      (item) => item.granted && item.state === "active",
    ),
  );
  assert.equal(result.restarted.removal.ok, false);
  assert.equal(result.restarted.removal.error.code, "CONFLICT");

  result.passed = true;
} catch (cause) {
  if (page) {
    await page.screenshot({ path: join(evidence, "failure.png") });
    await writeFile(
      join(evidence, "page.txt"),
      await page.locator("body").innerText(),
    );
  }
  result.error = String(cause.stack || cause);
  process.exitCode = 1;
} finally {
  await app?.close();
  await writeFile(join(evidence, "process.log"), log);
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    `GitHub desktop ${result.passed ? "passed" : "failed"}: ${evidence}`,
  );
}
