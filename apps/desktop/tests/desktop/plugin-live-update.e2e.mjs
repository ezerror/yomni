import { _electron as electron, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { c } from "tar";
import { setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-live-update-"));
const id = "example.live-update";
async function archive(version) {
  const root = join(data, `v${version}`);
  const pkg = join(root, "package");
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "fixture-live-update",
      version,
      type: "commonjs",
      exports: "./dist/index.cjs",
      pal: {
        id,
        apiVersion: 1,
        runtime: "node",
        manifest: "./pal-manifest.json",
      },
    }),
  );
  await writeFile(
    join(pkg, "pal-manifest.json"),
    JSON.stringify({
      title: "Live update fixture",
      permissions: [],
      declarations: {},
      activationScope: "global",
    }),
  );
  await writeFile(
    join(pkg, "dist/index.cjs"),
    "exports.activate=async()=>({});\n",
  );
  const file = join(data, `plugin-${version}.tgz`);
  await c({ file, gzip: true, cwd: root }, ["package"]);
  return file;
}

let app;
try {
  const files = [await archive("1.0.0"), await archive("2.0.0")];
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      PAL_TEST_DATA: join(data, "profile"),
      ELECTRON_RENDERER_URL: "",
    },
  });
  let page = await app.firstWindow();
  page = await setupAdministrator(app, page, {
    username: "owner",
    password: "owner-password-123",
  });
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeVisible();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [index, file] of files.entries()) {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, file);
    const result = await page.evaluate(async () => {
      const planned = await window.pal.plugins.market.importPackage();
      if (!planned.ok || !planned.value) return { planned };
      const confirmed = await window.pal.plugins.market.confirmInstall(
        planned.value.token,
      );
      return { planned, confirmed };
    });
    assert.equal(result.planned.ok, true, JSON.stringify(result.planned));
    assert.equal(result.confirmed.ok, true, JSON.stringify(result.confirmed));
    if (index === 0) {
      const enabled = await page.evaluate(
        (pluginId) => window.pal.plugins.setEnabled(pluginId, null, true),
        id,
      );
      assert.equal(enabled.ok, true, JSON.stringify(enabled));
    }
    const status = await page.evaluate(async (pluginId) => {
      const project = (await window.pal.projects.list()).activeId;
      return (await window.pal.plugins.list(project)).plugins.find(
        (plugin) => plugin.manifest.id === pluginId,
      );
    }, id);
    assert.equal(status?.manifest.version, index ? "2.0.0" : "1.0.0");
    assert.equal(status?.state, "active");
    assert.equal(status?.effectiveEnabled, true);
    if (index === 0)
      await page.evaluate(() => {
        window.__liveUpdateChanges = [];
        window.pal.plugins.onUiChanged((event) =>
          window.__liveUpdateChanges.push(event),
        );
      });
  }
  assert.equal(
    await page.evaluate(
      (pluginId) =>
        window.__liveUpdateChanges.some(
          (event) => event.owner === pluginId && event.codeChanged,
        ),
      id,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Desktop live package update passed without restarting Electron.",
  );
} finally {
  await app?.close();
  const checked = relative(tmpdir(), data);
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unsafe test cleanup");
  await rm(data, { recursive: true, force: true });
}
