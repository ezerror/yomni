import { _electron as electron, expect } from "@playwright/test";
import { mkdir, mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { releaseApi } from "../../../../tools/app-release.mjs";
import { workbenchPage } from "./native-services.mjs";
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const requestedProduct = process.argv[2] && resolve(process.argv[2]);
process.chdir(host);
let product = requestedProduct;
if (!product) {
  const release = resolve("release");
  const runs = (await readdir(release))
    .flatMap((name) => {
      const stamp = /-(\d{13})(?:-[a-z0-9]+)?$/i.exec(name)?.[1];
      if (!stamp) return [];
      if (name.startsWith("yomni-"))
        return [{ stamp, root: join(release, name) }];
      if (name.startsWith("app-release-"))
        return [{ stamp, root: join(release, name, "portable") }];
      return [];
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
  for (const run of runs) {
    try {
      product = JSON.parse(
        await readFile(join(run.root, "result.json"), "utf8"),
      ).paths[0];
      break;
    } catch {}
  }
}
if (!product)
  throw new Error(
    "Run npm run release:app first, or pass a packaged product directory",
  );
const currentVersion = JSON.parse(
  await readFile(join(product, "resources/app/package.json"), "utf8"),
).version;
const versionParts = currentVersion.split(".").map(Number);
versionParts[2]++;
const nextVersion = versionParts.join(".");
await mkdir("artifacts", { recursive: true });
const evidence = await mkdtemp(resolve("artifacts", "app-updates-desktop-"));
const api = await releaseApi();
const bytes = Buffer.alloc(4 * 1048576, 75);
bytes.write("MZ");
const assetHash = createHash("sha256").update(bytes).digest("hex");
const lock = JSON.parse(
  await readFile(join(product, "resources/plugins/lock.json"), "utf8"),
);
const release = {
  format: 1,
  repository: api.APP_REPOSITORY,
  channel: "stable",
  version: nextVersion,
  publishedAt: new Date().toISOString(),
  notes: {
    zhCN: "## 新功能\n- 主体后台检查新版本，底栏显示更新入口。\n- 下载过程中可以继续编辑消息。\n\n## 修复\n- 安装前校验包内容，并等待应用正常退出。",
    en: "## Updates\n- Background checks and download progress.",
  },
  capabilities: api.HOST_CAPABILITIES,
  bundledPlugins: lock.plugins.map((p) => ({ id: p.id, version: p.version })),
  assets: [
    {
      platform: "win32-x64",
      filename: `Yomni-Setup-${nextVersion}-x64.exe`,
      url: `https://github.com/${api.APP_REPOSITORY}/releases/download/v${nextVersion}/Yomni-Setup-${nextVersion}-x64.exe`,
      bytes: bytes.length,
      sha256: assetHash,
    },
  ],
};
const feedAtTag = api.APP_UPDATE_FEED.replace(
  "/latest/download/",
  `/download/v${nextVersion}/`,
);
const feedTagPath = new URL(feedAtTag).pathname;
const feedAtStorage =
  "https://release-assets.githubusercontent.com/update-fixture/metadata";
const assetAtCache =
  "https://objects.githubusercontent.com/update-fixture/installer";
const assetAtStorage =
  "https://release-assets.githubusercontent.com/update-fixture/installer";
const disallowed = "https://untrusted-update.invalid/metadata";
const routes = {
  [api.APP_UPDATE_FEED]: "/feed",
  [feedAtTag]: "/feed-tag",
  [feedAtStorage]: "/metadata",
  [release.assets[0].url]: "/asset",
  [assetAtCache]: "/asset-cache",
  [assetAtStorage]: "/installer",
  [disallowed]: "/disallowed",
};
const feedRequests = ["/feed", "/feed-tag", "/metadata"];
const requests = [];
let rejectRedirect = false;
const server = createServer((request, response) => {
  requests.push(request.url);
  const redirects = {
    "/feed": rejectRedirect ? disallowed : feedTagPath,
    "/feed-tag": feedAtStorage,
    "/asset": assetAtCache,
    "/asset-cache": assetAtStorage,
  };
  const location = redirects[request.url];
  if (location) return response.writeHead(302, { Location: location }).end();
  if (request.url === "/metadata") {
    return response
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(release));
  }
  if (request.url !== "/installer") return response.writeHead(404).end();
  response.setHeader("Content-Length", bytes.length);
  let offset = 0;
  const timer = setInterval(() => {
    if (offset >= bytes.length) {
      clearInterval(timer);
      response.end();
      return;
    }
    response.write(bytes.subarray(offset, offset + 262144));
    offset += 262144;
  }, 180);
  response.on("close", () => clearInterval(timer));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const address = `http://127.0.0.1:${server.address().port}`;
const data = join(evidence, "data");
await mkdir(data);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_CONFIG",
  "YOMNI_DEFAULT_CONFIG",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
  "YOMNI_DEV_BRIDGE_DIR",
  "YOMNI_DEV_SESSION_ID",
])
  delete env[name];
let app;
const updateButton = /^(Application updates|应用更新)$/;
const report = { product, currentVersion, nextVersion, requests, checks: [] };

async function launch() {
  app = await electron.launch({
    executablePath: join(product, "Yomni.exe"),
    args: [],
    cwd: data,
    env,
  });
  const browser = await app.evaluate(
    ({ app, net, session }, { routes, address }) => {
      // Keep Chromium's real request/response and redirect events. Route only
      // fixture URLs to loopback, and block other HTTP and HTTPS routes.
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["http://*/*", "https://*/*"] },
        ({ url }, decide) => decide({ cancel: !url.startsWith(address + "/") }),
      );
      const original = net.request;
      net.request = (options) => {
        const url = typeof options === "string" ? options : options.url;
        const route = routes[url];
        if (route) {
          return original({
            ...(typeof options === "string" ? {} : options),
            url: address + route,
          });
        }
        return original(options);
      };
      return {
        packaged: app.isPackaged,
        userData: app.getPath("userData"),
        version: app.getVersion(),
      };
    },
    { routes, address },
  );
  expect(browser.packaged).toBe(true);
  expect(browser.userData).toBe(join(data, "runtime", "electron"));
  expect(browser.version).toBe(currentVersion);
  const page = await workbenchPage(app);
  const skipSignIn = page.getByRole("button", {
    name: /^(Skip sign-in|跳过登录)$/,
  });
  const message = page.getByRole("textbox", { name: /^(Message|消息)$/ });
  await expect(skipSignIn.or(message).first()).toBeVisible({ timeout: 30000 });
  if (await skipSignIn.isVisible()) await skipSignIn.click();
  await expect(message).toBeEditable({ timeout: 30000 });
  return page;
}
try {
  const page = await launch();
  const entry = page.getByRole("button", { name: updateButton });
  const dialog = page.getByRole("dialog", { name: updateButton });
  await expect(entry).toBeVisible({ timeout: 30000 });
  expect(requests).toEqual(feedRequests);
  report.checks.push("automaticFeed");
  await entry.click();
  await expect(dialog).toContainText(`${currentVersion} → ${nextVersion}`);
  await expect(dialog).toContainText(/主体后台检查新版本|Background checks/);
  await page.screenshot({ path: join(evidence, "release-notes.png") });
  await dialog
    .getByRole("button", { name: /^(Download update|下载更新)$/ })
    .click();
  await expect(dialog).toBeHidden();
  await expect(entry).toHaveAttribute("aria-description", /\b[1-9]\d?%/);
  await page
    .getByRole("textbox", { name: /^(Message|消息)$/ })
    .fill("下载更新时仍可继续编辑");
  await page.screenshot({ path: join(evidence, "background-progress.png") });
  await expect(entry).toHaveAttribute(
    "aria-description",
    /Update is ready|更新已就绪/,
    {
      timeout: 15000,
    },
  );
  expect(requests).toEqual([
    ...feedRequests,
    ...feedRequests,
    "/asset",
    "/asset-cache",
    "/installer",
  ]);
  const expectedFile = `${assetHash}-${release.assets[0].filename}`;
  const downloaded = (await readdir(data, { recursive: true })).filter((path) =>
    path.endsWith(expectedFile),
  );
  expect(downloaded).toHaveLength(1);
  const saved = await readFile(join(data, downloaded[0]));
  expect(createHash("sha256").update(saved).digest("hex")).toBe(assetHash);
  report.checks.push("download");
  await entry.click();
  await expect(dialog).toContainText("100%");
  await expect(
    dialog.getByRole("button", { name: /^(Restart and install|重启并安装)$/ }),
  ).toBeDisabled();
  await page.screenshot({ path: join(evidence, "verified-update.png") });
  await app.close();
  app = undefined;
  const reopened = await launch();
  await expect(
    reopened.getByRole("button", { name: updateButton }),
  ).toHaveAttribute("aria-description", /Update is ready|更新已就绪/);
  report.checks.push("restored");

  await reopened.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  const nav = reopened.locator(".settings-nav");
  await expect(nav).toBeVisible();
  await nav
    .getByRole("button", { name: /^(General( settings)?|通用设置|常规)$/i })
    .click();
  const check = reopened.getByRole("button", {
    name: /^(Check for updates|检查更新)$/,
  });
  await check.click();
  await expect(
    reopened.getByText(/An update is available|发现新版本，可从状态栏查看/),
  ).toBeVisible();
  expect(requests.slice(-feedRequests.length)).toEqual(feedRequests);
  report.checks.push("manualSettings");
  await reopened.screenshot({ path: join(evidence, "settings-check.png") });

  rejectRedirect = true;
  const requestCount = requests.length;
  await check.click();
  await expect(
    reopened.getByText(/Could not check for updates|无法检查更新/),
  ).toBeVisible();
  expect(requests.slice(requestCount)).toEqual(["/feed"]);
  report.checks.push("rejectedRedirect");
  report.passed = true;
  console.log(`Application update desktop acceptance: ${evidence}`);
} catch (error) {
  report.error = String(error);
  report.passed = false;
  console.error(`Application update desktop evidence: ${evidence}`);
  throw error;
} finally {
  await app?.close().catch(() => {});
  await new Promise((ok) => server.close(ok));
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(report, null, 2),
  );
}
