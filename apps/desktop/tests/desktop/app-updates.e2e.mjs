import { _electron as electron, expect } from "@playwright/test";
import { mkdir, readFile, writeFile, cp, readdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { releaseApi } from "../../../../tools/app-release.mjs";
const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(host);
const evidence = resolve("artifacts", `app-updates-desktop-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const product = join(evidence, "product");
let source = process.argv[2];
if (!source) {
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
      source = JSON.parse(await readFile(join(run.root, "result.json"), "utf8"))
        .paths[0];
      break;
    } catch {}
  }
}
if (!source)
  throw new Error(
    "Run npm run release:app first, or pass a packaged product directory",
  );
const currentVersion = JSON.parse(
  await readFile(join(source, "resources/app/package.json"), "utf8"),
).version;
const versionParts = currentVersion.split(".").map(Number);
versionParts[2]++;
const nextVersion = versionParts.join(".");
await cp(source, product, { recursive: true });
await cp(resolve("out"), join(product, "resources/app/out"), {
  recursive: true,
});
const api = await releaseApi();
const bytes = Buffer.alloc(4 * 1048576, 75);
bytes.write("MZ");
const lock = JSON.parse(await readFile("plugin-packages/lock.json", "utf8"));
const release = {
  format: 1,
  repository: api.APP_REPOSITORY,
  channel: "stable",
  version: nextVersion,
  publishedAt: new Date().toISOString(),
  notes: {
    zhCN: "## 新功能\n- 主体后台检查新版本，左下角显示更新入口。\n- 下载过程中可以继续编辑消息。\n\n## 修复\n- 安装前校验包内容，并等待应用正常退出。",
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
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  ],
};
let checks = 0;
const server = createServer((request, response) => {
  if (request.url === "/release") {
    checks++;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(release));
    return;
  }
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
const env = {
  ...process.env,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
async function launch() {
  const application = await electron.launch({
    executablePath: join(product, "Yomni.exe"),
    args: [],
    env,
  });
  await application.evaluate(
    ({ net }, mapping) => {
      const original = net.request;
      net.request = (options) => {
        if (typeof options === "object" && options.url === mapping.feed)
          return original({ ...options, url: mapping.address + "/release" });
        if (typeof options === "object" && options.url === mapping.asset)
          return original({ ...options, url: mapping.address + "/installer" });
        return original(options);
      };
    },
    { feed: api.APP_UPDATE_FEED, asset: release.assets[0].url, address },
  );
  return application;
}
try {
  app = await launch();
  const page = await app.firstWindow();
  await expect
    .poll(
      () =>
        page.evaluate(() => window.yomni.updates.snapshot().then((s) => s.phase)),
      { timeout: 30000 },
    )
    .toBe("available");
  expect(checks).toBeGreaterThan(0);
  await page.getByRole("button", { name: "应用更新", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(
    `${currentVersion} → ${nextVersion}`,
  );
  await expect(page.getByRole("dialog")).toContainText("主体后台检查新版本");
  await page.screenshot({ path: join(evidence, "release-notes.png") });
  await page.getByRole("button", { name: "下载更新", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.yomni.updates.snapshot().then((s) => s.progress),
      ),
    )
    .toBeGreaterThan(0);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("下载更新时仍可继续编辑");
  await page.screenshot({ path: join(evidence, "background-progress.png") });
  await expect
    .poll(
      () =>
        page.evaluate(() => window.yomni.updates.snapshot().then((s) => s.phase)),
      { timeout: 15000 },
    )
    .toBe("ready");
  await page.getByRole("button", { name: "应用更新", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("100%");
  await expect(
    page.getByRole("button", { name: "重启并安装", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: join(evidence, "verified-update.png") });
  await app.close();
  app = await launch();
  const reopened = await app.firstWindow();
  await expect
    .poll(() =>
      reopened.evaluate(() =>
        window.yomni.updates.snapshot().then((s) => s.phase),
      ),
    )
    .toBe("ready");
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(
      {
        passed: true,
        automaticDiscovery: true,
        notes: true,
        backgroundProgress: true,
        editableDuringDownload: true,
        verified: true,
        restoredAfterRestart: true,
        portableInstallDisabled: true,
        checks,
      },
      null,
      2,
    ),
  );
  console.log(`Application update desktop acceptance: ${evidence}`);
} finally {
  if (app) await app.close();
  await new Promise((ok) => server.close(ok));
}
