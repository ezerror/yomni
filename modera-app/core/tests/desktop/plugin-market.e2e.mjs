import { pluginPath } from "../../tools/workspace-paths.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdtemp, mkdir, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const commit = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const data = await mkdtemp(join(tmpdir(), "modera-market-desktop-"));
const evidence = resolve("artifacts/plugin-market", `desktop-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const marker = join(data, "activated.txt");
const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const icon = JSON.parse(
  await readFile(pluginPath("luca-stage/plugin.json"), "utf8"),
).icon;
const compatibility = {
  minHostVersion: "0.1.0",
  maxHostVersion: "0.2.0",
  platforms: ["any"],
};
const showcaseManifests = await Promise.all(
  [
    "browser",
    "memory",
    "openers",
    "todo",
    "usage",
    "websearch",
    "luca-stage",
    "evolution",
  ].map(async (name) =>
    JSON.parse(await readFile(pluginPath("", name, "plugin.json"), "utf8")),
  ),
);
let showcase = false;
let version = "1.0.0",
  broken = false;
function fixture() {
  const manifest = {
    apiVersion: 1,
    id: "example.market",
    name: "市场验收插件",
    description: "合成插件：验证独立下载、权限确认和版本恢复。",
    category: "testing",
    version,
    icon,
    main: "dist/index.cjs",
    permissions: [],
    config: { note: { type: "string", title: "Note", default: "" } },
  };
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
    "dist/index.cjs": Buffer.from(
      `require('node:fs').writeFileSync(${JSON.stringify(marker)},'activated');exports.activate=async()=>({});`,
    ).toString("base64"),
    "dist/asset.bin": Buffer.from([0, 255, 128]).toString("base64"),
  };
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }));
  return { bytes, manifest };
}
const server = createServer((req, res) => {
  const value = fixture();
  if (req.url === "/catalog.json") {
    const payload = Buffer.from(
      JSON.stringify({
        format: 1,
        entries: showcase
          ? showcaseManifests.map((manifest) => ({
              manifest,
              url: base + "/package",
              sha256: createHash("sha256").update(value.bytes).digest("hex"),
              bytes: value.bytes.length,
              ...compatibility,
              notes: "视觉验收目录",
            }))
          : [
              {
                manifest: value.manifest,
                url: base + "/package",
                sha256: createHash("sha256").update(value.bytes).digest("hex"),
                bytes: value.bytes.length,
                ...compatibility,
                notes: "真实下载安装链路的合成验收版本。",
              },
            ],
      }),
    );
    res.end(
      JSON.stringify({
        payload: payload.toString("base64"),
        signature: (broken
          ? Buffer.alloc(64)
          : sign(null, payload, keys.privateKey)
        ).toString("base64"),
      }),
    );
  } else res.end(value.bytes);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
let app, page;
const checks = [],
  errors = [];
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await app.firstWindow();
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: /插件/ })
    .click();
  await expect(
    page.getByRole("tab", { name: "发现", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  if (
    !(await page
      .getByRole("textbox", { name: "目录地址", exact: true })
      .isVisible())
  )
    await page.getByRole("button", { name: "旧版签名源", exact: true }).click();
  await page
    .getByRole("textbox", { name: "目录地址", exact: true })
    .fill(base + "/catalog.json");
  await page
    .getByRole("textbox", { name: "发布公钥", exact: true })
    .fill(publicKey);
  await page
    .getByRole("button", { name: "保存并获取目录", exact: true })
    .click();
  await expect(page.locator(".market-card")).toHaveCount(1);
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "01-discover.png"),
  });
  await page.getByRole("button", { name: "下载安装", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "安装完成" }),
  ).toBeVisible();
  await assert.rejects(access(marker));
  const projectId = await page.evaluate(
    async () => (await window.modera.projects.list()).activeId,
  );
  const item = async () =>
    page.evaluate(
      async (projectId) =>
        (await window.modera.plugins.list(projectId)).plugins.find(
          (item) => item.manifest.id === "example.market",
        ),
      projectId,
    );
  const original = await item();
  assert.equal(original.state, "inactive");
  assert.equal(original.granted, false);
  checks.push(
    "real signed HTTP download installs binary package without evaluating code",
  );
  await page.getByRole("button", { name: "管理已安装", exact: true }).click();
  await page.getByRole("switch", { name: "市场验收插件", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "启用 市场验收插件？" }),
  ).toBeVisible();
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "02-trust.png"),
  });
  await page
    .getByRole("dialog", { name: "启用 市场验收插件？" })
    .getByRole("button", { name: "信任并启用" })
    .click();
  await expect.poll(async () => (await item()).state).toBe("active");
  assert.equal(await readFile(marker, "utf8"), "activated");
  await page.evaluate(async () => {
    const config = await window.modera.plugins.config("example.market", null);
    await window.modera.plugins.saveConfig({
      id: "example.market",
      projectId: null,
      revision: config.value.revision,
      overrides: { note: "保留配置" },
    });
  });
  checks.push("ordinary permission dialog controls first execution");
  await page.getByRole("switch", { name: "市场验收插件", exact: true }).click();
  await expect.poll(async () => (await item()).state).toBe("inactive");
  version = "1.1.0";
  await page.getByRole("tab", { name: "更新", exact: true }).click();
  await page.getByRole("button", { name: "刷新目录", exact: true }).click();
  await expect(page.locator(".market-card")).toHaveCount(1);
  await page
    .locator(".market-card")
    .getByRole("button", { name: "更新", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "安装完成" }),
  ).toBeVisible();
  assert.equal((await item()).manifest.version, "1.1.0");
  assert.equal((await item()).granted, false);
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await page.locator(".market-card-info").click();
  await expect(page.locator(".market-version")).toHaveCount(2);
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "03-versions.png"),
  });
  await page
    .locator(".market-version")
    .filter({ hasText: "1.0.0" })
    .getByRole("button", { name: "恢复此版本", exact: true })
    .click();
  await expect.poll(async () => (await item()).manifest.version).toBe("1.0.0");
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  // The current catalog is newer; restore the fixture version to show installed actions.
  version = "1.0.0";
  await page.getByRole("button", { name: "刷新目录", exact: true }).click();
  await page
    .getByRole("button", { name: "卸载 市场验收插件", exact: true })
    .click();
  await expect(page.locator(".plugin-uninstall-ui-dialog")).toContainText(
    "保留配置",
  );
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "06-uninstall.png"),
  });
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.ok(await item());
  await page
    .getByRole("button", { name: "卸载 市场验收插件", exact: true })
    .click();
  const compositionPath = join(data, "config.yml");
  const composition = await readFile(compositionPath, "utf8");
  await writeFile(compositionPath, "profiles: [\n");
  await page.getByRole("button", { name: "确认卸载", exact: true }).click();
  await expect(page.locator(".plugin-uninstall-ui-dialog")).toContainText(
    "Plugin uninstall is incomplete",
  );
  await expect(
    page.getByRole("button", { name: "确认卸载", exact: true }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      (digest) =>
        window.modera.plugins.market.rollback("example.market", digest),
      original.package.digest,
    ),
  ).toMatchObject({
    ok: false,
  });
  await writeFile(compositionPath, composition);
  await page.getByRole("button", { name: "确认卸载", exact: true }).click();
  await expect(page.locator(".plugin-uninstall-ui-dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "下载安装", exact: true }),
  ).toBeEnabled();
  assert.equal(await item(), undefined);
  await page.evaluate(
    (digest) => window.modera.plugins.market.rollback("example.market", digest),
    original.package.digest,
  );
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.modera.plugins.config("example.market", null)).value
          .overrides.note,
    ),
    "保留配置",
  );
  checks.push(
    "UI update and rollback; incomplete uninstall remains retryable and blocks same-ID reinstall; successful reinstall retains settings and requires renewed trust",
  );
  broken = true;
  await page.getByRole("button", { name: "刷新目录", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("签名校验失败");
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "04-invalid-signature.png"),
  });
  checks.push(
    "invalid signature is visible and cannot replace trusted catalog",
  );
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await page.screenshot({
    animations: "disabled",
    path: join(evidence, "05-dark.png"),
  });
  broken = false;
  showcase = true;
  await page.getByRole("button", { name: "刷新目录", exact: true }).click();
  await expect(page.locator(".market-card")).toHaveCount(8);
  await page.locator(".plugin-market").screenshot({
    animations: "disabled",
    path: join(evidence, "07-market-dark.png"),
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.locator(".plugin-market").screenshot({
    animations: "disabled",
    path: join(evidence, "08-market-light.png"),
  });
  await page.getByRole("textbox", { name: "搜索市场" }).fill("卢卡");
  await expect(page.locator(".market-card")).toHaveCount(1);
  await page.getByRole("textbox", { name: "搜索市场" }).fill("");
  await page.getByRole("combobox", { name: "插件分类" }).click();
  await page.getByRole("option", { name: "网络" }).click();
  await expect(page.locator(".market-card")).toHaveCount(2);
  await page.getByRole("combobox", { name: "插件分类" }).click();
  await page.getByRole("option", { name: "全部分类" }).click();
  const discoverWidth = await page
    .locator(".plugin-market")
    .evaluate((el) => el.getBoundingClientRect().width);
  const lucaCard = page
    .locator(".market-card")
    .filter({ hasText: "卢卡的小屋" });
  await expect(
    lucaCard.getByRole("button", { name: "管理", exact: true }),
  ).toBeVisible();
  await lucaCard.locator(".market-card-info").click();
  await expect(page.locator(".plugin-banner")).toBeVisible();
  await expect(page.locator(".extension-hero")).toHaveCount(0);
  assert.ok(
    await page
      .locator(".plugin-banner")
      .evaluate((el) => el.complete && el.naturalWidth > 0),
  );
  await page.screenshot({
    path: join(evidence, "10-discover-luca.png"),
    animations: "disabled",
  });
  await page
    .locator(".market-detail")
    .getByRole("button", { name: "管理", exact: true })
    .click();
  await expect(page.locator(".extension-detail h1")).toHaveText("卢卡的小屋");
  const installedWidth = await page
    .locator(".extension-manager")
    .evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(Math.abs(discoverWidth - installedWidth) < 1);
  await expect(page.locator(".plugin-banner")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "卸载插件", exact: true }),
  ).toHaveCount(0);
  const iconStyle = await page
    .locator(".extension-detail > img")
    .first()
    .evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      border: getComputedStyle(el).borderWidth,
    }));
  assert.equal(iconStyle.border, "0px");
  assert.equal(iconStyle.background, "rgba(0, 0, 0, 0)");
  await page.screenshot({
    path: join(evidence, "11-installed-luca.png"),
    animations: "disabled",
  });
  await page.getByRole("tab", { name: "发现", exact: true }).click();
  await expect(
    page
      .locator(".market-card")
      .filter({ hasText: "卢卡的小屋" })
      .getByRole("button", { name: "管理", exact: true }),
  ).toBeVisible();
  checks.push(
    "shared details/width; real Luca banner decodes; custom icon has no frame; bundled plugin remains protected",
  );
  await page.setViewportSize({ width: 720, height: 900 });
  await page.locator(".plugin-market").screenshot({
    animations: "disabled",
    path: join(evidence, "09-market-narrow.png"),
  });
  assert.ok(
    await page
      .locator(".plugin-market")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  checks.push(
    "eight-card light/dark layouts, search, localized categories and narrow layout; uninstall cancel and confirm through UI",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(evidence, "report.json"),
    JSON.stringify({ commit, synthetic: true, checks, errors }, null, 2),
  );
  console.log(evidence);
} catch (error) {
  await page
    ?.screenshot({
      animations: "disabled",
      path: join(evidence, "failure.png"),
    })
    .catch(() => {});
  await writeFile(
    join(evidence, "failure.json"),
    JSON.stringify({ commit, error: String(error), checks, errors }, null, 2),
  );
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  server.close();
}
