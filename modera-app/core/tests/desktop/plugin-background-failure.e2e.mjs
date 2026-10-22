import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const data = await mkdtemp(join(tmpdir(), "modera-background-failure-"));
const pluginDirectory = join(data, "background-plugin");
const pluginId = "example.background-failure";
const title = "后台失败验收";
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.modera));
  const session = await page.evaluate(async (name) => {
    const draft = await window.modera.conversations
      .create("default")
      .then((result) => result.value);
    return (await window.modera.conversations.update(draft.id, { title: name }))
      .value;
  }, title);
  await page.reload();
  await expect(
    page.locator(".conversation-row").filter({ hasText: title }),
  ).toBeVisible();
  await mkdir(pluginDirectory);
  await writePluginPackage(join(pluginDirectory), {
    apiVersion: 1,
    id: pluginId,
    name: "Background failure fixture",
    version: "1.0.0",
    main: "index.cjs",
    permissions: [],
  });
  await writeFile(
    join(pluginDirectory, "index.cjs"),
    `
exports.activate = async (context) => {
  setTimeout(() => {
    context.runBackground({
      sessionId: ${JSON.stringify(session.id)},
      runId: ${JSON.stringify(randomUUID())},
      projectId: "default",
      label: "Fixture background task",
    }, async () => { throw new Error("private failure details"); });
    context.runBackground({
      sessionId: ${JSON.stringify(session.id)},
      runId: ${JSON.stringify(randomUUID())},
      projectId: "default",
      label: "Cancellable background task",
    }, signal => new Promise(resolve => signal.addEventListener("abort", resolve, { once: true })));
  }, 100);
  return {};
};
`,
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, pluginDirectory);
  expect(
    await page.evaluate(() => window.modera.plugins.importDirectory()),
  ).toMatchObject({ ok: true });
  const enabled = await page.evaluate(async (id) => {
    const ticket = await window.modera.plugins.prepareEnable(id, null, true);
    if (!ticket.ok) return ticket;
    return window.modera.plugins.setEnabled(id, null, true, ticket.value.token);
  }, pluginId);
  expect(enabled).toMatchObject({ ok: true });
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.modera.plugins.backgroundFailures()))
          .length,
    )
    .toBe(1);
  const failure = (
    await page.evaluate(() => window.modera.plugins.backgroundFailures())
  )[0];
  expect(failure).toMatchObject({
    owner: pluginId,
    sessionId: session.id,
    label: "Fixture background task",
  });
  expect(JSON.stringify(failure)).not.toContain("private failure details");
  const row = page.locator(".conversation-row").filter({ hasText: title });
  const indicator = row.locator(
    ".conversation-background.has-failures > summary",
  );
  await expect(indicator).toBeVisible();
  const recentToggle = page
    .locator(".conversation-list-heading .sidebar-group-toggle")
    .filter({ hasText: "最近" });
  await recentToggle.click();
  await expect(recentToggle.locator(".conversation-unread-dot")).toBeVisible();
  await recentToggle.click();

  await indicator.click();
  await expect(row.locator(".background-popover")).toContainText(
    "Fixture background task",
  );
  await row.getByRole("button", { name: "清除失败提示" }).click();
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.modera.plugins.backgroundFailures()))
          .length,
    )
    .toBe(0);
  await expect(
    row.locator(".conversation-background.has-failures"),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      (id) => window.modera.plugins.setEnabled(id, null, false),
      pluginId,
    ),
  ).toMatchObject({ ok: true });
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.modera.plugins.backgroundTasks()))
          .length,
    )
    .toBe(0);
  expect(
    await page.evaluate(() => window.modera.plugins.backgroundFailures()),
  ).toEqual([]);
  await expect(row.locator(".conversation-background")).toHaveCount(0);
  console.log(
    "PASS: managed plugin background failures are visible and dismissible; cancellation is not reported as failure",
  );
} finally {
  await app?.close();
}
