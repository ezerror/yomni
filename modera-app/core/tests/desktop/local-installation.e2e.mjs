import { _electron as electron, expect } from "@playwright/test";
import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import {
  accountPage,
  setupAdministrator,
  workspacePage,
} from "./account-pages.mjs";

if (!process.argv[2] || !process.argv[3])
  throw new Error("Pass a product executable and an isolated data directory");
const executablePath = resolve(process.argv[2]);
const data = resolve(process.argv[3]);
await mkdir(data, { recursive: true });
if ((await readdir(data)).length)
  throw new Error("Acceptance requires an empty isolated data directory");
const env = {
  ...process.env,
  MODERA_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
  NODE_PATH: "",
};
for (const key of Object.keys(env))
  if (
    /^(ELECTRON_RUN_AS_NODE|MODERA_TEST_DATA|MODERA_PLUGINS_DIR|MODERA_CONFIG|MODERA_DEFAULT_CONFIG|MODERA_TRUSTED_CORE_PLUGINS_DIR)$/.test(
      key,
    ) ||
    /(?:API_KEY|TOKEN|PASSWORD|SECRET)$/i.test(key)
  )
    delete env[key];
// The product must carry its own runtimes, rather than finding developer Node/pnpm on PATH.
env.PATH = `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`;
let app;
const result = { passed: false, launches: [] };
try {
  for (const initial of [true, false]) {
    const started = performance.now();
    app = await electron.launch({ executablePath, cwd: data, args: [], env });
    expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    await app.evaluate(({ session }) => {
      globalThis.__offlineRequests = [];
      globalThis.fetch = async (url) => {
        globalThis.__offlineRequests.push(String(url));
        throw new Error("Acceptance: offline");
      };
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["http://*/*", "https://*/*"] },
        (_details, callback) => callback({ cancel: true }),
      );
    });
    let page;
    if (initial)
      page = await setupAdministrator(app, await accountPage(app), {
        username: "localcheck",
        displayName: "Local acceptance",
        password: "Local-check-123!",
      });
    else page = await workspacePage(app);
    await expect(
      page.getByRole("textbox", { name: "消息", exact: true }),
    ).toBeEditable({ timeout: 30000 });
    const plugins = await page.evaluate(async () =>
      window.modera.plugins.list(
        (await window.modera.projects.list()).activeId,
      ),
    );
    expect(plugins.errors).toEqual([]);
    const active = plugins.plugins
      .filter((p) => p.state === "active")
      .map((p) => p.manifest.id);
    const lock = JSON.parse(
      await readFile(
        join(executablePath, "../resources/plugins/lock.json"),
        "utf8",
      ),
    );
    for (const plugin of lock.plugins) expect(active).toContain(plugin.id);
    const blockedRequests = await app.evaluate(() => globalThis.__offlineRequests);
    expect(blockedRequests).toEqual([]);
    result.launches.push({
      initial,
      editableMs: Math.round(performance.now() - started),
      active,
      blockedRequests,
    });
    await page.screenshot({
      path: join(data, initial ? "first.png" : "restart.png"),
    });
    await app.close();
    app = undefined;
  }
  result.passed = true;
} finally {
  await app?.close();
  await writeFile(
    join(data, "acceptance.json"),
    JSON.stringify(result, null, 2),
  );
}
console.log(JSON.stringify(result));
