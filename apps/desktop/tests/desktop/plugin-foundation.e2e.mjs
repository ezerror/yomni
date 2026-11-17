import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createTestRenderer } from "./dev-renderer.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `plugin-foundation-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const root = join(artifacts, "plugins");
const markers = join(artifacts, "markers");
await mkdir(markers);
for (const name of ["first", "second"]) {
  const id = `example.${name}`;
  const directory = join(root, name);
  await mkdir(join(directory, "ui"), { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: `example-${name}`,
      version: "1.0.0",
      type: "commonjs",
      exports: "./index.cjs",
      yomni: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    }),
  );
  const command = {
    id: `${id}.read`,
    title: "Read status",
    readOnly: true,
    requiredPermissions: [],
    inputSchema: { type: "object" },
  };
  await writeFile(
    join(directory, "yomni-manifest.json"),
    JSON.stringify({
      title: `Foundation ${name}`,
      permissions: [],
      declarations: {
        provides: { commands: [command] },
        consumes: {
          commands: [
            {
              id: "yomni.frontend.settings",
              reason: "Read this plugin's application settings",
            },
          ],
        },
      },
      contributions: ["commands"],
      settings: { title: "Settings", frontend: "main" },
      frontends: { main: { root: "ui", entry: "index.html" } },
      config: {
        greeting: { type: "string", title: "Greeting", default: name },
      },
    }),
  );
  const marker = join(markers, `${name}.json`);
  await writeFile(
    join(directory, "index.cjs"),
    `
    const fs=require('node:fs/promises');let count=0;let state;
    exports.activate=async host=>{
      state={activations:++count,disposed:false};await fs.writeFile(${JSON.stringify(marker)},JSON.stringify(state));
      host.lifetime.defer(async()=>{state.disposed=true;await fs.writeFile(${JSON.stringify(marker)},JSON.stringify(state));});
      return {commands:[{...${JSON.stringify(command)},run:async()=>state}],settings:{commands:[${JSON.stringify(command.id)}]}};
    };
  `,
  );
  await writeFile(
    join(directory, "ui/index.html"),
    `<!doctype html><html><head><meta charset="utf-8"><style>
    body{background:var(--yomni-page);color:var(--yomni-ink);font:14px var(--yomni-font);padding:16px}h1{font-size:16px;font-weight:500}
    </style></head><body><h1>Foundation ${name}</h1><p id="value"></p><script src="main.js"></script></body></html>`,
  );
}
for (const name of ["first", "second"])
  await writeFile(
    join(root, name, "ui/main.js"),
    `
  window.addEventListener('DOMContentLoaded',async()=>{
    await window.yomniPlugin.ready();const config=await window.yomniPlugin.settings.read();
    document.getElementById('value').textContent=config.values.greeting;window.fixtureReady=true;
  });
`,
  );
const defaults = join(artifacts, "default.yml");
await writeFile(
  defaults,
  "version: 1\nprofiles:\n  default:\n    plugins:\n      yomni.app-projects: { enabled: false }\n      example.first: { enabled: true }\n      example.second: { enabled: true }\n",
);
const renderer = await createTestRenderer(data);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  YOMNI_TEST_CLOSE_DIALOG: "1",
  YOMNI_PLUGINS_DIR: root,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: root,
  YOMNI_DEFAULT_CONFIG: defaults,
  ELECTRON_RENDERER_URL: renderer.resolvedUrls.local[0],
};
delete env.ELECTRON_RUN_AS_NODE;
let app, page;
const errors = [],
  stderr = [],
  screenshots = [];
const state = async (name) =>
  JSON.parse(await readFile(join(markers, `${name}.json`), "utf8"));
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr?.on("data", (chunk) => stderr.push(String(chunk)));
  const account = await app.firstWindow();
  await account.waitForFunction(() => !!window.yomni?.userAccounts);
  await account.evaluate(() =>
    window.yomni.userAccounts.setup({
      username: "foundation",
      displayName: "Foundation",
      password: "fixture-foundation-123",
    }),
  );
  await expect
    .poll(
      async () => {
        page = app
          .windows()
          .find(
            (value) =>
              value.url().startsWith(renderer.resolvedUrls.local[0]) &&
              !value.url().endsWith("#account"),
          );
        return (
          !!page &&
          (await page
            .locator(".extension-manager")
            .isVisible()
            .catch(() => false))
        );
      },
      { timeout: 60000 },
    )
    .toBe(true);
  page.setDefaultTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.message));
  const initial = await page.evaluate(() => window.yomni.plugins.list(null));
  assert.equal(
    initial.plugins.find((item) => item.manifest.id === "yomni.app-projects")
      .state,
    "inactive",
  );
  assert.equal(
    initial.plugins.find((item) => item.manifest.id === "yomni.app-shell").state,
    "active",
  );
  for (const name of ["first", "second"]) {
    assert.equal(
      initial.plugins.find((item) => item.manifest.id === `example.${name}`)
        .state,
      "active",
    );
    assert.deepEqual(await state(name), { activations: 1, disposed: false });
  }
  await expect(page.getByText("Manage scope", { exact: true })).toHaveCount(0);
  await expect(page.getByText("管理范围", { exact: true })).toHaveCount(0);
  const handles = await page.evaluate(async () =>
    Promise.all(
      ["first", "second"].map((name) =>
        window.yomni.surfaces.mount({
          kind: "settings",
          id: `example.${name}`,
          projectId: null,
          locale: "en",
        }),
      ),
    ),
  );
  await page.evaluate(async (handles) => {
    await Promise.all(
      handles.map((id, index) =>
        window.yomni.surfaces.layout(id, {
          x: 20 + index * 620,
          y: 160,
          width: 600,
          height: 380,
          visible: true,
          mode: "dark",
          accent: "#888888",
        }),
      ),
    );
  }, handles);
  const guests = async () =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((value) => value.getURL().startsWith("yomni-plugin-ui:"))
        .map((value) => ({ id: value.id, url: value.getURL() })),
    );
  await expect.poll(async () => (await guests()).length).toBe(2);
  const contents = await guests();
  const greetings = [];
  for (const guest of contents) {
    await expect
      .poll(() =>
        app.evaluate(
          async ({ webContents }, id) =>
            webContents
              .fromId(id)
              .executeJavaScript("Boolean(window.fixtureReady)"),
          guest.id,
        ),
      )
      .toBe(true);
    greetings.push(
      await app.evaluate(
        async ({ webContents }, id) =>
          webContents
            .fromId(id)
            .executeJavaScript(
              "(async () => (await window.yomniPlugin.settings.read()).values.greeting)()",
            ),
        guest.id,
      ),
    );
    const file = join(artifacts, `guest-${guest.id}.png`);
    const bytes = await app.evaluate(
      async ({ webContents }, id) => [
        ...(await webContents.fromId(id).capturePage()).toPNG(),
      ],
      guest.id,
    );
    await writeFile(file, Buffer.from(bytes));
    screenshots.push(file);
  }
  assert.deepEqual(greetings.sort(), ["first", "second"]);
  await page.evaluate((id) => window.yomni.surfaces.close(id), handles[0]);
  assert.deepEqual(await state("first"), { activations: 1, disposed: false });
  assert.deepEqual(await state("second"), { activations: 1, disposed: false });
  await expect.poll(async () => (await guests()).length).toBe(1);
  const disable = await page.evaluate(() =>
    window.yomni.plugins.setEnabled("example.first", false),
  );
  assert.equal(disable.ok, true, JSON.stringify(disable));
  await expect.poll(async () => (await state("first")).disposed).toBe(true);
  assert.deepEqual(await state("second"), { activations: 1, disposed: false });
  assert.equal((await guests()).length, 1);
  await page.evaluate((id) => window.yomni.surfaces.close(id), handles[1]);
  assert.deepEqual(await state("second"), { activations: 1, disposed: false });
  await expect.poll(async () => (await guests()).length).toBe(0);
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
    const add = page.locator(".extension-add-menu-trigger").first();
    await add.click();
    await expect(page.getByRole("menu")).toBeVisible();
    const menuFile = join(artifacts, `${locale}-${mode}-menu.png`);
    await page.screenshot({ path: menuFile, animations: "disabled" });
    screenshots.push(menuFile);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    const card = page
      .locator(".yomni-extension-catalog-item")
      .filter({ hasText: "Foundation second" });
    await card.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".yomni-extension-detail-header")).toBeVisible();
    const detailFile = join(artifacts, `${locale}-${mode}-detail.png`);
    await page.screenshot({ path: detailFile, animations: "disabled" });
    screenshots.push(detailFile);
    await page.locator(".yomni-extension-back").click();
    await expect(card).toBeVisible();
    const file = join(artifacts, `${locale}-${mode}.png`);
    await page.screenshot({ path: file, animations: "disabled" });
    screenshots.push(file);
  }
  const enableProjects = await page.evaluate(() =>
    window.yomni.plugins.setEnabled("yomni.app-projects", true),
  );
  assert.equal(enableProjects.ok, true, JSON.stringify(enableProjects));
  await expect(page.locator(".activity-bar")).toBeVisible({ timeout: 30000 });
  assert.deepEqual(await state("second"), { activations: 1, disposed: false });
  await app.close();
  app = undefined;
  assert.equal((await state("second")).disposed, true);
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        screenshots,
        errors,
        stderr,
        noProject: true,
        simultaneousViews: 2,
        recoverProjects: true,
        shutdownDisposed: true,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ artifacts, screenshots }));
} catch (error) {
  await writeFile(
    join(artifacts, "failure.json"),
    JSON.stringify({ error: String(error), stderr, errors }, null, 2),
  );
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await renderer.close();
}
