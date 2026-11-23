import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { nativeContributionCall, workbenchPage } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const artifacts = join(
  host,
  "artifacts/desktop",
  `plugin-handbook-examples-${Date.now()}`,
);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
const configFile = join(artifacts, "isolated.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
for (const key of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEV_BRIDGE_DIR",
])
  delete env[key];
const report = {
  artifacts,
  checks: [],
  screenshots: [],
  errors: [],
  typography: [],
};
let app, page, pid;
const call = (alias, method, input = {}, options) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
    options,
  );
const guestCall = (id, code) =>
  app.evaluate(
    ({ webContents }, { id, code }) =>
      webContents.fromId(id).executeJavaScript(code),
    { id, code },
  );
try {
  app = await electron.launch({
    args: [join(host, "tests/desktop/bootstrap.mjs")],
    cwd: host,
    env,
    timeout: 60000,
  });
  pid = await app.evaluate(() => process.pid);
  page = await workbenchPage(app);
  page.on("pageerror", (e) => report.errors.push(e.message));
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 60000,
  });
  await page.evaluate(() => localStorage.setItem("yomni.locale", "en"));
  await page.reload();
  await expect(page.locator(".composer textarea")).toBeVisible({
    timeout: 45000,
  });
  await resizeNativeWorkbench(app, page, 1240, 900);
  for (const name of ["Harbor", "Field notes"]) {
    const path = join(artifacts, "workspaces", name);
    await mkdir(path, { recursive: true });
    await call("projectOperations", "importDirectory", {
      path,
      displayName: name,
    });
  }
  const harbor = (await call("projects", "snapshot")).snapshot.items.find(
    (item) => item.name === "Harbor",
  );
  const activeProject = (await call("projects", "snapshot")).snapshot.activeId;
  const conversation = await call("workflowWrite", "create", {
    args: [activeProject],
  });
  await call("workflowWrite", "update", {
    args: [conversation.id, { title: "Handbook acceptance" }],
  });
  await page.getByText("Handbook acceptance", { exact: true }).last().click();
  for (const runtime of ["frontend", "node"]) {
    const sources = JSON.parse(
      await readFile(
        join(
          host,
          `../../plugins/plugin-manager/skills/plugin-development/examples/project-panel-${runtime}.json`,
        ),
        "utf8",
      ),
    );
    const pluginId = JSON.parse(sources["package.json"]).yomni.id;
    let revision = await call("pluginManagement", "prepareRevision", {
      sources,
    });
    assert.equal(revision.status, "validated", JSON.stringify(revision.checks));
    const before = await app.evaluate(({ webContents }) =>
      Math.max(...webContents.getAllWebContents().map((w) => w.id)),
    );
    const deployed = await call(
      "pluginManagement",
      "deployRevision",
      { id: revision.id, open: true },
      { scope: { sessionId: conversation.id } },
    );
    assert.equal(deployed.opened, true);
    let guest;
    await expect
      .poll(
        async () =>
          (guest = await app.evaluate(async ({ webContents }, after) => {
            for (const w of webContents
              .getAllWebContents()
              .filter((w) => w.id > after)
              .sort((a, b) => b.id - a.id))
              if (
                await w
                  .executeJavaScript(
                    "!!document.querySelector('#project-list')",
                  )
                  .catch(() => false)
              )
                return w.id;
          }, before)),
        { timeout: 30000 },
      )
      .toBeTruthy();
    const evaluate = (code) => guestCall(guest, code);
    await expect
      .poll(() =>
        evaluate("document.querySelector('#connection-state').textContent"),
      )
      .toBe("Connected");
    report.typography.push(
      await evaluate(
        `({runtime:${JSON.stringify(runtime)},fonts:Object.fromEntries(['html','body','h1','#connection-state','input','#save-state'].map(selector=>[selector,getComputedStyle(document.querySelector(selector)).fontFamily])),tokens:['--yomni-font','--font-sans'].map(name=>[name,getComputedStyle(document.documentElement).getPropertyValue(name)])})`,
      ),
    );
    await evaluate(
      `document.querySelector('[data-project-id="${harbor.id}"]').click()`,
    );
    await evaluate(
      `{const field=document.querySelector('#project-name');field.value='Harbor ${runtime}';field.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#save-project').click();}`,
    );
    await expect
      .poll(
        async () =>
          (await call("projects", "snapshot")).snapshot.items.find(
            (item) => item.id === harbor.id,
          )?.name,
      )
      .toBe(`Harbor ${runtime}`);
    await call("projectOperations", "rename", {
      id: harbor.id,
      name: `Harbor external ${runtime}`,
    });
    await expect
      .poll(() => evaluate("document.querySelector('#project-name').value"))
      .toBe(`Harbor external ${runtime}`);
    await evaluate(
      "{const field=document.querySelector('#project-name');field.value='Draft preserved';field.dispatchEvent(new Event('input',{bubbles:true}));}",
    );
    await call("projectOperations", "rename", {
      id: harbor.id,
      name: `Harbor incoming ${runtime}`,
    });
    await expect
      .poll(() =>
        evaluate("document.querySelector('#project-list').textContent"),
      )
      .toContain(`Harbor incoming ${runtime}`);
    assert.equal(
      await evaluate("document.querySelector('#project-name').value"),
      "Draft preserved",
    );
    const installed = (await call("pluginCatalog", "list")).plugins.find(
      (item) => item.manifest.id === pluginId,
    );
    assert.equal(installed.state, "active");
    if (runtime === "node")
      assert.ok(
        installed.manifest.tools.some(
          (tool) => tool.id === "project_lens_summary",
        ),
      );
    if (runtime === "node") {
      sources["ui/index.html"] = sources["ui/index.html"].replaceAll(
        "Project Lens",
        "Project Lens updated",
      );
      const update = await call("pluginManagement", "prepareRevision", {
        sources,
        parent: revision.id,
      });
      assert.equal(update.status, "validated", JSON.stringify(update.checks));
      await call(
        "pluginManagement",
        "deployRevision",
        { id: update.id, open: true },
        { scope: { sessionId: conversation.id } },
      );
      revision = update;
      await expect
        .poll(
          async () =>
            (guest = await app.evaluate(async ({ webContents }) => {
              for (const w of webContents.getAllWebContents())
                if (
                  await w
                    .executeJavaScript(
                      "document.title==='Project Lens updated' && !!document.querySelector('#project-list')",
                    )
                    .catch(() => false)
                )
                  return w.id;
            })),
          { timeout: 30000 },
        )
        .toBeTruthy();
      await expect
        .poll(() =>
          evaluate("document.querySelector('#connection-state').textContent"),
        )
        .toBe("Connected");
      report.checks.push(
        "Node panel reopened the new frontend while updating the active revision",
      );
    }
    for (const mode of ["light", "dark"]) {
      await call("appearance", "setMode", { mode });
      await page.waitForTimeout(500);
      const png = await app.evaluate(
        async ({ webContents }, id) =>
          (await webContents.fromId(id).capturePage())
            .toPNG()
            .toString("base64"),
        guest,
      );
      const file = join(artifacts, `${runtime}-${mode}.png`);
      await writeFile(file, Buffer.from(png, "base64"));
      report.screenshots.push(file);
    }
    await page.reload();
    await expect(page.locator(".composer textarea")).toBeVisible({
      timeout: 45000,
    });
    await page.getByText("Handbook acceptance", { exact: true }).last().click();
    await call(
      "pluginManagement",
      "deployRevision",
      { id: revision.id, open: true },
      { scope: { sessionId: conversation.id } },
    );
    await expect
      .poll(
        async () =>
          app.evaluate(async ({ webContents }) => {
            for (const w of webContents.getAllWebContents())
              if (
                await w
                  .executeJavaScript(
                    "document.querySelector('#connection-state')?.textContent==='Connected'",
                  )
                  .catch(() => false)
              )
                return true;
            return false;
          }),
        { timeout: 30000 },
      )
      .toBe(true);
    assert.equal(
      await page
        .getByRole("button", { name: "Reopen panel", exact: true })
        .count(),
      0,
    );
    report.checks.push(
      `${runtime}: complete package compiled, installed, activated and opened; actual read/write, clean-field updates, draft preservation, subscription and restored reopen passed`,
    );
  }
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  report.failure = String(error.stack ?? error);
  if (page)
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(report, null, 2),
  );
  if (app) {
    const child = app.process();
    await app
      .evaluate(({ app }) => setTimeout(() => app.exit(0), 100))
      .catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
    if (pid) {
      try {
        process.kill(pid);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    if (child.exitCode === null) child.kill();
  }
}
