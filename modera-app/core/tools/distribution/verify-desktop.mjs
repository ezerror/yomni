import { _electron as electron, expect } from "@playwright/test";
import {
  mkdir,
  mkdtemp,
  cp,
  readFile,
  writeFile,
  rename,
  readdir,
} from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

if (!process.argv[2])
  throw new Error("Usage: verify-desktop.mjs <portable-directory>");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const source = resolve(process.argv[2]);
const testRoot = await mkdtemp(join(tmpdir(), "modera-packaged-"));
const product = join(testRoot, "Modera");
const evidence = join(
  root,
  "artifacts/m1-independent-delivery",
  `desktop-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
await cp(source, product, { recursive: true });
const result = { source, product, testRoot, passed: false, steps: [] };
let app;
let page;
const errors = [];
async function launch(data) {
  await mkdir(join(testRoot, data), { recursive: true });
  const env = {
    ...process.env,
    NODE_PATH: "",
    ELECTRON_RENDERER_URL: "",
    MODERA_DATA_DIR: join(testRoot, data),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    executablePath: join(product, "Modera.exe"),
    args: [],
    cwd: testRoot,
    env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  const actual = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    path: app.getAppPath(),
    data: app.getPath("userData"),
    versions: process.versions,
  }));
  expect(actual.packaged).toBe(true);
  expect(actual.data).toBe(join(testRoot, data));
  expect(actual.path.startsWith(product)).toBe(true);
  result.runtime = actual;
}
async function guest(code) {
  return app.evaluate(async ({ webContents }, code) => {
    const target = webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes("settings.html"));
    if (!target) return null;
    for (let attempt = 0; attempt < 12; attempt++) {
      try {
        return await target.executeJavaScript(code);
      } catch (error) {
        if (
          !String(error).includes("Frontend request rate exceeded") ||
          attempt === 11
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    }
  }, code);
}
try {
  await launch("data");
  const list = await page.evaluate(async () => {
    const project = (await window.modera.projects.list()).activeId;
    return window.modera.plugins.list(project);
  });
  const selection = JSON.parse(
    await readFile(
      join(product, "resources/bundled-plugins.json"),
      "utf8",
    ),
  );
  expect(list.plugins).toHaveLength(selection.core.length + 1);
  expect(list.plugins.find(item => item.manifest.id === "modera.find-skills")?.manifest.kind).toBe("skill");
  expect(
    list.plugins.some((item) => item.manifest.id === "modera.memory"),
  ).toBe(false);
  result.steps.push(
    "packaged host discovered only configured core plugins outside checkout",
  );
  const packageRoot = resolve(
    process.argv[3] || join(root, "release/plugin-market"),
  );
  const packageName = (await readdir(packageRoot)).find(
    (name) =>
      name.startsWith("modera.memory-") && name.endsWith(".moderax"),
  );
  if (!packageName)
    throw new Error(
      "Build optional packages first with npm run package:plugins",
    );
  await app.evaluate(
    ({ dialog }, path) => {
      globalThis.originalOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    },
    join(packageRoot, packageName),
  );
  await page.evaluate(() => window.modera.plugins.market.importPackage());
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = globalThis.originalOpenDialog;
  });
  result.steps.push(
    "memory installed from standalone binary package without activation",
  );
  const lucaPackage = (await readdir(packageRoot)).find(
    (name) =>
      name.startsWith("modera.luca-stage-") && name.endsWith(".moderax"),
  );
  if (!lucaPackage) throw new Error("Missing independent Luca package");
  await app.evaluate(
    ({ dialog }, path) => {
      globalThis.originalOpenDialog = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    },
    join(packageRoot, lucaPackage),
  );
  await page.evaluate(() => window.modera.plugins.market.importPackage());
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = globalThis.originalOpenDialog;
  });
  await page.evaluate(async () => {
    const project = null; // The no-conversation settings page uses global scope.
    for (const id of [
      "modera.memory",
      "modera.search",
      "modera.luca-stage",
    ]) {
      const ticket = await window.modera.plugins.prepareEnable(
        id,
        project,
        true,
      );
      await window.modera.plugins.setEnabled(
        id,
        project,
        true,
        ticket.token,
      );
    }
  });
  result.enabled = await page.evaluate(async () =>
    window.modera.plugins.list(
      (await window.modera.projects.list()).activeId,
    ),
  );
  for (const id of ["modera.memory", "modera.search"])
    expect(
      result.enabled.plugins.find((plugin) => plugin.manifest.id === id)?.state,
    ).toBe("active");
  await page.getByRole("button", { name: "卢卡的小屋", exact: true }).click();
  const scene = page
    .frameLocator("iframe[data-plugin-stage]")
    .locator("#scene");
  await expect
    .poll(async () => Number(await scene.getAttribute("data-frames")), {
      timeout: 30000,
    })
    .toBeGreaterThan(12);
  await expect(
    page.frameLocator("iframe[data-plugin-stage]").locator("#error"),
  ).toBeHidden();
  await page.screenshot({ path: join(evidence, "luca-independent.png") });
  result.steps.push(
    "independently installed Luca renders Three.js and binary GLB assets in packaged host",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "记忆设置", exact: true })
    .click();
  await expect
    .poll(() => guest("document.body.innerText"), { timeout: 20000 })
    .toContain("学习与召回");
  const added = await guest(
    `window.moderaPlugin.settings.action('manage', JSON.stringify({action:'add',scope:'global',text:'M1 packaged SQLite worker verification'}))`,
  );
  const stored = await guest(
    `window.moderaPlugin.settings.action('manage', JSON.stringify({action:'list',scope:'global'}))`,
  );
  expect(JSON.stringify(stored)).toContain(
    "M1 packaged SQLite worker verification",
  );
  result.memory = { added, stored };
  result.steps.push(
    "memory frontend and native database worker write/read passed",
  );
  await page.screenshot({ path: join(evidence, "memory.png") });
  // Playwright's page screenshot excludes Electron child WebContentsViews.
  const frontendImage = await app.evaluate(
    async ({ webContents, BrowserWindow }) => {
      const target = webContents
        .getAllWebContents()
        .find((w) => w.getURL().includes("settings.html"));
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (v) => v.webContents === target,
      );
      if (!view?.getVisible() || view.getBounds().width <= 0)
        throw new Error("Memory frontend is not visible");
      return (await target.capturePage()).toPNG().toString("base64");
    },
  );
  await writeFile(
    join(evidence, "memory-frontend.png"),
    Buffer.from(frontendImage, "base64"),
  );
  await app.close();
  app = undefined;

  await launch("data");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "记忆设置", exact: true })
    .click();
  await expect
    .poll(() => guest("document.body.innerText"), { timeout: 20000 })
    .toContain("学习与召回");
  expect(
    JSON.stringify(
      await guest(
        `window.moderaPlugin.settings.action('manage', JSON.stringify({action:'list',scope:'global'}))`,
      ),
    ),
  ).toContain("M1 packaged SQLite worker verification");
  result.steps.push("memory survives packaged host restart");
  await app.close();
  app = undefined;

  // Move only the disposable copy's plugin directory, after verifying containment.
  const pluginRoot = resolve(product, "resources/plugins");
  const inside = relative(resolve(testRoot), pluginRoot);
  if (inside.startsWith("..") || isAbsolute(inside))
    throw new Error("Unsafe test plugin move");
  await rename(pluginRoot, join(testRoot, "plugins-held-for-verification"));
  await launch("empty-data");
  const empty = await page.evaluate(async () =>
    window.modera.plugins.list(
      (await window.modera.projects.list()).activeId,
    ),
  );
  expect(empty.plugins).toHaveLength(0);
  await page.screenshot({ path: join(evidence, "empty-host.png") });
  result.steps.push("host boots with no shipped plugins and fresh data");
  expect(errors).toEqual([]);
  result.abi = JSON.parse(
    await readFile(join(product, "resources/host-runtime.json"), "utf8"),
  );
  result.passed = true;
} catch (error) {
  result.error = String(error.stack ?? error);
  if (page)
    await page
      .screenshot({ path: join(evidence, "failure.png") })
      .catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close();
  result.errors = errors;
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  process.stdout.write(
    `Packaged acceptance ${result.passed ? "passed" : "failed"}: ${evidence}\n`,
  );
}
