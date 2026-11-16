import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";

const artifacts = resolve("artifacts/desktop", `project-owner-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const directory = join(artifacts, "imported-directory");
await mkdir(directory);
const renderer = await createTestRenderer(data);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [],
  stderr = [],
  screenshots = [];
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (chunk) => {
    stderr.push(String(chunk));
    if ((process.env.YOMNI_E2E_VERBOSE ?? process.env.YOMNI_E2E_VERBOSE) === "1")
      process.stderr.write(chunk);
  });
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "project-owner",
      displayName: "Project owner",
      password: "fixture-project-owner-123",
    }),
  );
  let page;
  await expect
    .poll(
      async () => {
        page = app
          .windows()
          .find(
            (value) =>
              value.url().startsWith(renderer.resolvedUrls.local[0]) &&
              !value.url().includes("#account"),
          );
        return (
          !!page &&
          (await page
            .locator(".activity-bar")
            .isVisible()
            .catch(() => false))
        );
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.on("pageerror", (error) => errors.push(error.message));
  const initial = await page.evaluate(() => window.yomni.projects.list());
  assert(initial.items.some((item) => item.id === "default"));
  const status = await page.evaluate(() => window.yomni.plugins.list(null));
  assert.equal(
    status.plugins.find((plugin) => plugin.manifest.id === "yomni.app-projects")
      ?.state,
    "active",
  );
  assert(initial.items.every((item) => item.resourceId));
  assert(!initial.items.some((item) => item.id === "independent"));
  const drafts = await page.evaluate(async () => {
    const first = await window.yomni.conversations.create(null);
    const second = await window.yomni.conversations.create(null);
    if (!first.ok || !second.ok)
      throw new Error(JSON.stringify({ first, second }));
    return { first: first.value, second: second.value };
  });
  assert(drafts.first.workspaceBinding?.resourceId, JSON.stringify(drafts));
  assert(drafts.second.workspaceBinding?.resourceId, JSON.stringify(drafts));
  assert.notEqual(
    drafts.first.workspaceBinding.resourceId,
    drafts.second.workspaceBinding.resourceId,
  );
  assert.notEqual(
    drafts.first.workspaceBinding.path,
    drafts.second.workspaceBinding.path,
  );
  const independentWorkspace = await page.evaluate(
    async (id) => window.yomni.conversations.workspace("independent", id),
    drafts.first.id,
  );
  assert.equal(
    independentWorkspace.ok,
    true,
    JSON.stringify(independentWorkspace),
  );
  assert.equal(
    independentWorkspace.value.resourceId,
    drafts.first.workspaceBinding.resourceId,
  );
  assert.equal(
    independentWorkspace.value.path,
    drafts.first.workspaceBinding.path,
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, directory);
  await page.evaluate(() => window.yomni.projects.importDirectory());
  const imported = await page.evaluate(() => window.yomni.projects.list());
  const project = imported.items.find((item) => item.source === "local");
  assert(project);
  const rename = await page.evaluate(
    (id) => window.yomni.projects.rename(id, "Owner persistence"),
    project.id,
  );
  assert.equal(rename.ok, true, JSON.stringify(rename));
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.yomni.projects.list())).items.find(
          (item) => item.id === project.id,
        )?.name,
    )
    .toBe("Owner persistence");
  for (const [locale, mode, width] of [
    ["en", "dark", 1360],
    ["zh-CN", "light", 820],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      async ({ locale, mode }) => {
        const { i18n } = await import("/src/i18n/index.ts");
        const theme = await import("/src/app/theme.ts");
        await i18n.changeLanguage(locale);
        theme.saveThemePreferences({ ...theme.readThemePreferences(), mode });
      },
      { locale, mode },
    );
    await page.waitForTimeout(450);
    const path = join(artifacts, `${locale}-${mode}.png`);
    await page.screenshot({ path, animations: "disabled" });
    screenshots.push(path);
  }
  const files = await readdir(data, { recursive: true });
  const catalogs = files.filter((path) => path.endsWith("projects.json"));
  assert.equal(catalogs.length, 1, JSON.stringify(catalogs));
  assert(catalogs[0].includes("yomni.app-projects"), catalogs[0]);
  const disk = JSON.parse(await readFile(join(data, catalogs[0]), "utf8"));
  assert(
    disk.items.some(
      (item) => item.id === project.id && item.name === "Owner persistence",
    ),
  );
  const removed = await page.evaluate(
    (id) => window.yomni.projects.remove(id),
    project.id,
  );
  assert.equal(removed.ok, true, JSON.stringify(removed));
  await expect
    .poll(async () => {
      const catalog = JSON.parse(
        await readFile(join(data, catalogs[0]), "utf8"),
      );
      return (
        !catalog.items.some((item) => item.id === project.id) &&
        !(catalog.pendingPluginCleanupIds ?? []).includes(project.id)
      );
    })
    .toBe(true);
  await app.close();
  app = undefined;
  assert.deepEqual(errors, []);
  assert(
    !stderr.some((line) =>
      /Error occurred in handler|UnhandledPromiseRejection|Conversation subscription ended/.test(
        line,
      ),
    ),
    stderr.join("\n"),
  );
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { errors, stderr, screenshots, catalogs, importedAndRemoved: true },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, screenshots }));
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ error: String(error), errors, stderr }, null, 2),
  );
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await renderer.close();
}
