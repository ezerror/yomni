import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-revision-desktop-"));
const artifacts = resolve(
  "artifacts/m3-conversation-evolution",
  `desktop-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
await writeFile(join(artifacts, "fixture.json"), JSON.stringify({ data }));
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const launch = () =>
  electron.launch({ args: [resolve("core/tests/desktop/bootstrap.mjs")], env });
try {
  app = await launch();
  const page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  const result = await page.evaluate(async () => {
    const api = window.modera.plugins.revisions;
    const manifest = {
      apiVersion: 1,
      id: "test.desktop-candidate",
      name: "M3 Candidate",
      version: "1.0.0",
      main: "dist/index.cjs",
      permissions: [],
    };
    const source = {
      "plugin.json": JSON.stringify(manifest),
      "src/index.ts": "export const activate = () => ({});",
    };
    const first = await api.prepare({ sources: source });
    if (!first.ok || first.value.status !== "validated")
      throw new Error(JSON.stringify(first));
    const installed = await api.install(first.value.id);
    if (!installed.ok) throw new Error(JSON.stringify(installed));
    const next = await api.prepare({
      parent: first.value.id,
      sources: {
        ...source,
        "plugin.json": JSON.stringify({ ...manifest, version: "2.0.0" }),
        "src/index.ts":
          'export const activate = () => { throw new Error("M3_FAILED_ACTIVATION"); };',
      },
    });
    if (!next.ok) throw new Error(JSON.stringify(next));
    return {
      first: first.value,
      next: next.value,
      projectId: (await window.modera.projects.list()).activeId,
    };
  });
  assert.equal(result.next.status, "validated");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /插件/ })
    .click();
  await page.getByRole("tab", { name: "已安装" }).click();
  await page
    .locator(".mu-manage-item")
    .filter({ hasText: "M3 Candidate" })
    .click();
  const toggle = page.getByRole("switch", {
    name: "M3 Candidate",
    exact: true,
  });
  const enable = async () => {
    await toggle.click();
    await page.getByRole("button", { name: "信任并启用", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  };
  await expect(
    page.getByRole("heading", { name: "候选版本", exact: true }),
  ).toBeVisible();
  await enable();
  await toggle.click();
  const v2 = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "2.0.0" }) });
  await v2.locator("summary").click();
  await v2.getByRole("button", { name: "选择此版本" }).click();
  await expect(v2.locator("summary")).toContainText("已安装");
  await enable();
  await expect(
    page.getByRole("alert").filter({ hasText: "M3_FAILED_ACTIVATION" }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "failed-candidate.png") });
  await toggle.click();
  const v1 = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "1.0.0" }) });
  await v1.locator("summary").click();
  await v1.getByRole("button", { name: "选择此版本" }).click();
  await expect(v1.locator("summary")).toContainText("已安装");
  await enable();
  await expect(
    page.getByRole("alert").filter({ hasText: "M3_FAILED_ACTIVATION" }),
  ).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "restored-version.png") });
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow();
  await expect(
    reopened.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  const snapshot = await reopened.evaluate(
    (projectId) => window.modera.plugins.list(projectId),
    result.projectId,
  );
  const installed = snapshot.plugins.find(
    (plugin) => plugin.manifest.id === "test.desktop-candidate",
  );
  assert.equal(installed.revisionId, result.first.id);
  assert.equal(installed.effectiveEnabled, true);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify({ passed: true, ...result, installed }, null, 2),
  );
  console.log(`Revision desktop acceptance passed: ${artifacts}`);
} catch (error) {
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  if (app)
    await (
      await app.firstWindow()
    )
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
}
