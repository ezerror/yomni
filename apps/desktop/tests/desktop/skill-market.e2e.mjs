import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { _electron as electron, expect } from "@playwright/test";
import JSZip from "jszip";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(host);
const artifacts = join(host, "artifacts/desktop", `skill-market-${Date.now()}`);
const profile = join(artifacts, "profile");
const home = join(artifacts, "home");
const screenshots = process.env.YOMNI_SKILL_MARKET_SCREENSHOTS || artifacts;
await mkdir(screenshots, { recursive: true });
await mkdir(profile, { recursive: true });
await mkdir(home, { recursive: true });
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
const auth = await localAuthFixture();
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configFile = join(artifacts, "fixture.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const live = process.env.YOMNI_SKILL_MARKET_LIVE === "1";
let artworkServer, fixtureIcon;
if (!live) {
  artworkServer = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "image/svg+xml" });
    response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" rx="8" fill="#5751eb"/><path d="M12 20h16M20 12v16" stroke="white" stroke-width="3"/></svg>',
    );
  });
  await new Promise((done) => artworkServer.listen(0, "127.0.0.1", done));
  fixtureIcon = `http://127.0.0.1:${artworkServer.address().port}/skill.svg`;
}
const zip = new JSZip();
zip.file("agent-skills-main/skills/unrelated/SKILL.md", "x".repeat(70 * 1024));
zip.file(
  "agent-skills-main/.agents/skills/web-design-guidelines",
  "../../skills/web-design-guidelines",
  { unixPermissions: 0o120777 },
);
zip.file(
  "agent-skills-main/skills/web-design-guidelines/SKILL.md",
  "---\nname: web-design-guidelines\ndescription: Review interface design\n---\n# Interface review\n\nReview the interface and complete the requested task.\n\n- Check contrast.\n- Verify **keyboard access**.\n",
);
zip.file(
  "agent-skills-main/skills/web-design-guidelines/references/checks.md",
  "Check contrast and keyboard operations.",
);
const fixtureZip = join(artifacts, "source.zip");
await writeFile(
  fixtureZip,
  await zip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
);
const hubZip = new JSZip();
hubZip.file(
  "SKILL.md",
  "---\nname: skillhub-design\ndescription: SkillHub design fixture\n---\nReview the interface.\n",
);
hubZip.file("references/checks.md", "Check keyboard access.");
const hubFixture = join(artifacts, "skillhub.zip");
await writeFile(hubFixture, await hubZip.generateAsync({ type: "nodebuffer" }));
const linkedZip = new JSZip();
linkedZip.file(
  "linked-main/skills/rejected/SKILL.md",
  "---\nname: rejected\ndescription: Linked resource fixture\n---\nRead the resource.\n",
);
linkedZip.file(
  "linked-main/skills/rejected/reference.md",
  "../../../other.md",
  { unixPermissions: 0o120777 },
);
const linkedFixture = join(artifacts, "linked.zip");
await writeFile(
  linkedFixture,
  await linkedZip.generateAsync({ type: "nodebuffer", platform: "UNIX" }),
);
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `
import { app, net } from "electron";
import { readFile } from "node:fs/promises";
app.setPath("userData", process.env.YOMNI_TEST_DATA);
const nativeFetch = net.fetch.bind(net);
if (${JSON.stringify(!live)}) {
  let browseFailures = 0;
  net.fetch = async (input, options) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
    if (url.hostname === "api.skillhub.cn" && url.pathname === "/api/skills") {
      const keyword = url.searchParams.get("keyword");
      const page = Number(url.searchParams.get("page"));
      const indices = keyword ? [0] : page === 1 ? Array.from({ length: 50 }, (_, i) => i) : [49, 50];
      return Response.json({ code: 0, data: { skills: indices.map(i => ({ slug: "hub-" + i, name: i === 0 ? "SkillHub design" : "hub-fixture-" + i, description: "Design skill from SkillHub", description_zh: "SkillHub 设计技能", iconUrl: ${JSON.stringify(fixtureIcon)}, namespace: { handle: "fixture", publicSlug: "hub-" + i }, publisher: { name: "SkillHub fixture" } })), total: keyword ? 1 : 51 } });
    }
    if (url.hostname === "api.skillhub.cn" && url.pathname === "/api/v1/download") return new Response(await readFile(${JSON.stringify(hubFixture)}));
    if (url.hostname === "skills.sh" && url.pathname.startsWith("/api/skills/all-time/")) {
      const page = Number(url.pathname.split("/").at(-1));
      if (browseFailures > 0) { browseFailures--; return new Response("Unavailable", { status: 503 }); }
      const start = page === 0 ? 0 : 23;
      const count = page === 0 ? 24 : 13;
      return Response.json({ skills: Array.from({ length: count }, (_, index) => ({ source: "example/skills", skillId: "fixture-" + (start + index), name: "fixture-" + (start + index), installs: 1000 - start - index })), hasMore: page === 0 });
    }
    if (url.hostname === "skills.sh" && url.pathname === "/api/search") {
      const q = url.searchParams.get("q");
      if (q === "broken") return new Response("Unavailable", { status: 503 });
      if (q === "offline-fixture") { browseFailures = 1; return Response.json({ skills: [] }); }
      return Response.json({ skills: q === "no-match" ? [] : q === "linked-fixture" ? [{ id: "example/linked/rejected", source: "example/linked", name: "rejected" }] : [{ id: "vercel-labs/agent-skills/web-design-guidelines", source: "vercel-labs/agent-skills", name: "web-design-guidelines", installs: 42 }] });
    }
    if (url.hostname === "codeload.github.com") return new Response(await readFile(url.pathname.startsWith("/example/linked/") ? ${JSON.stringify(linkedFixture)} : ${JSON.stringify(fixtureZip)}));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return nativeFetch(input, options);
    return new Response("Not available in the local fixture", {status: 503});
  };
}
await import(${JSON.stringify(pathToFileURL(join(host, "out/main/index.js")).href)});
`,
);
const env = {
  ...process.env,
  // The skill scanner also checks ~/.agents/skills and ~/.yomni/skills.
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: join(home, ".codex"),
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
  "GITHUB_TOKEN",
  "GH_TOKEN",
])
  delete env[key];
const result = { artifacts, live, checks: [], screenshots: [], pageErrors: [] };
const logs = [];
let app, page;
const call = (alias, method, input = {}) =>
  nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    alias,
    method,
    input,
  );
async function openPlugins() {
  await expect(async () => {
    if (!(await page.locator(".plugin-settings-view").isVisible()))
      await page
        .locator('[data-workbench-id="plugins"]:visible')
        .first()
        .click();
    await expect(page.locator(".plugin-settings-view")).toBeVisible({
      timeout: 1800,
    });
  }).toPass({ timeout: 15000 });
}
async function launch() {
  app = await electron.launch({ args: [bootstrap], cwd: host, env });
  app.on("window", (target) => {
    target.on("pageerror", (error) => result.pageErrors.push(error.message));
    target.on("console", (message) => {
      if (["warning", "error"].includes(message.type()))
        logs.push(`[renderer ${message.type()}] ${message.text()}\n`);
    });
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.setDefaultTimeout(20000);
  if (!live) {
    await page.route("https://github.com/**", (route) => {
      if (route.request().url().includes("/anthropics.png"))
        return route.fulfill({ status: 404, body: "" });
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="#333433"/><path d="M9 29L20 9l11 20Z" fill="white"/></svg>',
      });
    });
  }
  await prepareAccount(page, auth.credentials);
  await expect(page.locator(".application-layout")).toBeVisible();
  await resizeNativeWorkbench(app, page, 1280, 850);
  await openPlugins();
}
async function quit() {
  const close = app.waitForEvent("close", { timeout: 10000 });
  void call("application", "quit").catch(() => {});
  await close.catch(() => app.process().kill());
  app = undefined;
}
async function capture(name, keepPointer = false) {
  if (!keepPointer) await page.mouse.move(5, 400);
  await page.waitForTimeout(500);
  const path = join(screenshots, `${name}.png`);
  await page.screenshot({ path });
  result.screenshots.push(path);
  const overflow = await page
    .locator(
      ".skill-market-grid, .skill-browser .yomni-collection-toolbar, .skill-market-detail, .skill-library-list, .skill-library-detail, .skill-instructions-body, .skill-install-review",
    )
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.scrollWidth - node.clientWidth > 1)
        .map((node) => node.className),
    );
  assert.deepEqual(overflow, [], name + " horizontally overflows");
  assert.equal(
    await page
      .locator(".plugin-settings-view")
      .evaluate((element) => element.scrollWidth > element.clientWidth + 1),
    false,
  );
}
async function waitForInstall(name) {
  const review = page.locator(".skill-install-review");
  await expect(review).toBeVisible();
  const confirm = review.getByRole("button", {
    name: /^(确认安装|Confirm install)$/,
  });
  await expect(confirm).toBeEnabled({ timeout: 120000 });
  await expect(review.locator(".skill-install-files")).toContainText(
    "SKILL.md",
  );
  await expect(review.locator(".skill-install-document")).not.toBeEmpty();
  if (!live) {
    await expect(review.locator(".skill-install-files")).toContainText(
      "references/checks.md",
    );
    await expect(review.locator(".skill-install-document")).toContainText(
      "Review the interface",
    );
  }
  await capture(name);
  await confirm.click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: /^(立即启用|Enable now)$/ }),
  ).toBeVisible({ timeout: 120000 });
  await expect(review).toHaveCount(0);
  await expect(page.locator(".skill-market-detail")).toHaveCount(0);
}
const installButton = (entry) =>
  entry.getByRole("button", { name: /^(预览并安装|Preview and install)$/ });
async function verifyInstalledInstructions(name, content) {
  const detail = page.locator(".skill-library-detail");
  await expect(detail).toBeVisible();
  await expect(detail.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  const preview = detail.getByRole("button", {
    name: /^(预览技能正文|Preview instructions)$/,
  });
  await expect(preview).toBeEnabled();
  const body = detail.locator(".skill-instructions-body");
  await expect(body).toHaveCount(0);
  await preview.click();
  await expect(body).toBeVisible();
  if (!live) await expect(body).toContainText(content);
  if (!live && name === "installed-instructions") {
    await expect(
      body.getByRole("heading", { name: "Interface review" }),
    ).toBeVisible();
    await expect(body.locator("strong")).toContainText("keyboard access");
  }
  await capture(name);
  await detail.getByRole("button", { name: /^(收起|Collapse)$/ }).click();
  await expect(body).toHaveCount(0);
}
const card = () =>
  page.locator(
    '[id="skill-market-vercel-labs/agent-skills/web-design-guidelines"]',
  );
async function market() {
  await page.getByRole("tab", { name: /^(发现|Discover)$/ }).click();
  await page.getByRole("tab", { name: /^(技能|Skills)$/ }).click();
  await expectOnlineCatalog();
}
async function expectOnlineCatalog() {
  const cards = page.locator(".skill-market-grid .yomni-catalog-card");
  if (!live) await expect(cards).toHaveCount(30);
  else
    await expect
      .poll(() => cards.count(), { timeout: 25000 })
      .toBeGreaterThan(6);
}
try {
  await launch();
  await market();
  result.checks.push("online-default-browsing");
  const initialCount = await page
    .locator(".skill-market-grid .yomni-catalog-card")
    .count();
  result.catalogCounts = { initial: initialCount };
  await page.getByRole("button", { name: "加载更多", exact: true }).click();
  if (!live)
    await expect(
      page.locator(".skill-market-grid .yomni-catalog-card"),
    ).toHaveCount(42);
  else
    await expect
      .poll(
        () => page.locator(".skill-market-grid .yomni-catalog-card").count(),
        { timeout: 25000 },
      )
      .toBeGreaterThan(initialCount);
  result.checks.push("paged-browsing-and-deduplication");
  result.catalogCounts.loaded = await page
    .locator(".skill-market-grid .yomni-catalog-card")
    .count();
  await capture("loaded-more");
  await page.getByRole("button", { name: "刷新目录", exact: true }).click();
  await expectOnlineCatalog();
  await page
    .locator(".skill-market-grid .yomni-catalog-card")
    .first()
    .scrollIntoViewIfNeeded();
  await capture("online-market-light");
  const first = page.locator(".skill-market-grid .yomni-catalog-card").first();
  const cover = first.locator(".yomni-catalog-card-cover");
  await expect(cover).toBeVisible();
  const bounds = await cover.boundingBox();
  assert.ok(
    Math.abs(bounds.width - bounds.height * 1.6) < 2,
    "Expected a 16:10 skill cover",
  );
  const action = installButton(first);
  await expect(action).toBeVisible();
  await expect(action).toBeEnabled();
  result.presentation = await first.evaluate((element) => {
    const button = element.querySelector(".yomni-card-footer button");
    const title = element.querySelector(".yomni-card-title");
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect(),
      card = element.getBoundingClientRect();
    return {
      titleFont: getComputedStyle(title).fontFamily,
      action: {
        color: style.color,
        background: style.backgroundColor,
        opacity: style.opacity,
        visibility: style.visibility,
        inside:
          rect.left >= card.left &&
          rect.right <= card.right &&
          rect.top >= card.top &&
          rect.bottom <= card.bottom,
        width: rect.width,
        height: rect.height,
      },
    };
  });
  assert.ok(result.presentation.action.inside);
  assert.equal(result.presentation.action.opacity, "1");
  assert.ok(
    result.presentation.action.height >= 24 &&
      result.presentation.action.height <= 34,
  );
  assert.ok(result.presentation.action.width >= 44);
  const openButtons = page.locator(
    ".skill-market-grid .yomni-catalog-card-open",
  );
  await page.locator(".skill-market").getByRole("textbox").press("ArrowDown");
  await expect(openButtons.first()).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(openButtons.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(openButtons.first()).toBeFocused();
  await cover.click();
  await expect(page.locator(".skill-market-detail")).toBeVisible();
  await page.locator(".yomni-extension-back").click();
  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await expect(first).toHaveAttribute("data-layout", "row");
  await expect(installButton(first)).toBeVisible();
  await capture("online-market-list");
  await page.getByRole("button", { name: "默认顺序", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "名称排序", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const names = await page
    .locator(".skill-market-grid .yomni-card-title")
    .allTextContents();
  const compare = new Intl.Collator("zh-CN", {
    numeric: true,
    sensitivity: "base",
  }).compare;
  assert.deepEqual(names, names.slice().sort(compare));
  await page.getByRole("button", { name: "名称排序", exact: true }).click();
  await page.getByRole("button", { name: "网格视图", exact: true }).click();
  await expect(first).toHaveAttribute("data-layout", "cover");
  result.checks.push(
    "skill-cover-and-list",
    "whole-card-opens-detail",
    "gallery-arrow-navigation",
  );
  await card()
    .getByRole("button", { name: "web-design-guidelines", exact: true })
    .press("Enter");
  await expect(page.locator(".skill-market-detail")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "刷新目录", exact: true }),
  ).toHaveCount(0);
  await capture("detail-light");
  await page.locator(".yomni-extension-back").click();
  const search = page.locator(".skill-market").getByRole("textbox");
  await search.fill("web design");
  if (!live)
    await expect(
      page.locator(".skill-market-grid .yomni-catalog-card"),
    ).toHaveCount(1);
  await expect(card()).toBeVisible();
  await capture("search-results");
  await search.press("Enter");
  await expect(page.locator(".skill-market-detail")).toBeVisible();
  await page.locator(".yomni-extension-back").click();
  await expect(search).toHaveValue("web design");
  await expect(card().locator(".yomni-catalog-card-open")).toBeFocused();
  result.checks.push("search-enter-and-retain");
  if (!live) {
    await search.fill("no-match");
    await expect(
      page.getByText("没有匹配的技能，请调整搜索或筛选条件。", { exact: true }),
    ).toBeVisible();
    await search.fill("broken");
    await expect(page.getByRole("alert")).toContainText(
      "操作未完成，请检查网络或技能来源后重试。",
    );
    assert.equal(
      (await page.locator(".skill-market").innerText()).includes(
        "RemoteHostError",
      ),
      false,
    );
    await page.getByRole("button", { name: "浏览精选", exact: true }).click();
    await expect(
      page.locator(".skill-market-grid .yomni-catalog-card"),
    ).toHaveCount(6);
    await expect(
      page.locator(".skill-market-grid .catalog-monogram").first(),
    ).toBeVisible();
    await capture("curated-skills-light");
    result.checks.push("empty-search", "network-failure-recovery");
    const pdf = page
      .locator(".skill-market-grid")
      .getByRole("button", { name: "pdf", exact: true });
    const pane = page.locator(".plugins-workbench");
    const originalScroll = await pane.evaluate((node) => {
      node.scrollTop = 80;
      return node.scrollTop;
    });
    assert.ok(originalScroll > 0);
    await pdf.press("Enter");
    const detail = page.locator(".skill-market-detail");
    const related = detail.locator(".skill-related");
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText("pdf");
    await expect(related.locator(".yomni-card-title")).toHaveText([
      "docx",
      "xlsx",
      "pptx",
    ]);
    await capture("curated-detail-light");
    await related.getByRole("button", { name: "docx", exact: true }).click();
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText("docx");
    await expect(related.locator(".yomni-card-title")).toHaveText([
      "pdf",
      "xlsx",
      "pptx",
    ]);
    await detail.locator(".yomni-extension-back").click();
    await expect(pdf).toBeFocused();
    await expect
      .poll(() => pane.evaluate((node) => node.scrollTop))
      .toBe(originalScroll);
    result.checks.push("related-skills-and-catalog-return");
    await search.fill("linked-fixture");
    const rejected = page
      .locator(".skill-market-grid .yomni-catalog-card")
      .filter({
        has: page.getByRole("button", { name: "rejected", exact: true }),
      });
    await installButton(rejected).click();
    await expect(page.getByRole("alert")).toContainText(
      "操作未完成，请检查网络或技能来源后重试。",
    );
    const review = page.locator(".skill-install-review");
    await expect(review.getByRole("button", { name: "确认安装" })).toHaveCount(
      0,
    );
    await review.getByRole("button", { name: "重新获取预览" }).click();
    await expect(review.getByRole("alert")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(review).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await search.fill("");
    await expectOnlineCatalog();
    await search.fill("offline-fixture");
    await expect(
      page.getByText("没有匹配的技能，请调整搜索或筛选条件。", { exact: true }),
    ).toBeVisible();
    await search.fill("");
    await expect(page.getByRole("status")).toContainText(
      "在线目录暂不可用，当前显示精选技能。",
    );
    await expect(
      page.locator(".skill-market-grid .yomni-catalog-card"),
    ).toHaveCount(6);
    await capture("offline-featured");
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expectOnlineCatalog();
    await expect(page.getByRole("alert")).toHaveCount(0);
    result.checks.push("offline-fallback-and-recovery");
    result.checks.push("selected-skill-link-rejection");
  }
  const dialog = page.getByRole("dialog");
  await installButton(card()).click();
  await expect(
    page.locator(".skill-install-review .skill-install-document"),
  ).toBeVisible({ timeout: 120000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(installButton(card())).toBeEnabled();
  await installButton(card()).click();
  await waitForInstall("install-review");
  result.checks.push(
    "review-file-and-instructions",
    "escape-review-before-install",
  );
  await capture("install-prompt");
  await dialog
    .getByRole("button", { name: /^(立即启用|Enable now)$/ })
    .press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(
    card().getByRole("button", { name: /^(已安装|Installed)$/ }),
  ).toBeEnabled();
  result.checks.push("download-install-enable", "installed-detection");
  const states = page.getByRole("tablist", { name: "安装状态" });
  await states.getByRole("tab", { name: /^已安装/ }).click();
  await expect(
    page.locator(".skill-market-grid .yomni-catalog-card"),
  ).toHaveCount(1);
  await expect(card()).toBeVisible();
  await states.getByRole("tab", { name: /^未安装/ }).click();
  await expect(card()).toHaveCount(0);
  await states.getByRole("tab", { name: /^全部/ }).click();
  await expect(card()).toBeVisible();
  await card().getByRole("button", { name: "已安装", exact: true }).click();
  await expect(page.locator(".skill-library-detail")).toContainText(
    "web-design-guidelines",
  );
  await market();
  result.checks.push(
    "installed-status-filter",
    "installed-card-links-to-detail",
  );
  if (live) {
    await search.fill("");
    await expectOnlineCatalog();
    const presentation = page
      .locator(".skill-market-grid .yomni-catalog-card")
      .filter({ has: page.getByRole("button", { name: "pptx", exact: true }) });
    await installButton(presentation).click();
    await waitForInstall("presentation-review");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      presentation.getByRole("button", { name: "启用", exact: true }),
    ).toBeVisible();
    result.checks.push(
      "large-presentation-skill-install",
      "escape-install-prompt",
    );
  }
  for (const dark of [true, false]) {
    await call("appearance", "setMode", { mode: dark ? "dark" : "light" });
    for (const width of [1280, 760]) {
      await resizeNativeWorkbench(app, page, width, 850);
      await search.scrollIntoViewIfNeeded();
      await capture(`${dark ? "dark" : "light"}-${width}`);
      await card()
        .getByRole("button", { name: "web-design-guidelines", exact: true })
        .press("Enter");
      await capture(`${dark ? "dark" : "light"}-${width}-detail`);
      await page.locator(".yomni-extension-back").click();
    }
  }
  await card().locator(".yomni-catalog-card-open").click();
  await page
    .locator(".skill-market-detail")
    .getByRole("button", { name: /^(管理已安装|Manage installed)$/ })
    .click();
  await verifyInstalledInstructions(
    "installed-instructions",
    "Review the interface and complete the requested task.",
  );
  await page.locator(".yomni-extension-back").click();
  result.checks.push(
    "market-links-to-installed-skill",
    "installed-instructions-on-demand",
  );
  await page.getByRole("tab", { name: /^(已安装|Installed)$/ }).click();
  await page.getByRole("tab", { name: /^(技能|Skills)\s*\d/ }).click();
  const installedCard = page
    .locator(".skill-library-list .yomni-extension-catalog-item")
    .filter({ has: page.getByText("web-design-guidelines", { exact: true }) });
  await expect(installedCard.locator("img")).toHaveAttribute(
    "src",
    "https://github.com/vercel-labs.png?size=80",
  );
  await expect(installedCard.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await capture("installed-skills-light");
  await installedCard.getByRole("switch").click();
  await expect(installedCard.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await installedCard.locator(".yomni-catalog-card-open").press("Enter");
  await expect(page.locator(".skill-library-detail")).toBeVisible();
  await expect(page.locator(".skill-library-detail img")).toHaveAttribute(
    "src",
    "https://github.com/vercel-labs.png?size=80",
  );
  await expect(page.locator(".skill-instructions-body")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "预览技能正文" })).toHaveCount(
    0,
  );
  await expect(
    page.locator(".skill-library-detail").getByRole("switch"),
  ).toHaveAttribute("aria-checked", "false");
  await capture("installed-detail");
  await page.locator(".yomni-extension-back").click();
  result.checks.push("installed-library", "global-switch", "keyboard-details");
  await quit();
  await launch();
  await page.getByRole("tab", { name: /^(技能|Skills)\s*\d/ }).click();
  await expect(
    page
      .locator(".skill-library-list .yomni-extension-catalog-item")
      .filter({ has: page.getByText("web-design-guidelines", { exact: true }) })
      .getByRole("switch"),
  ).toHaveAttribute("aria-checked", "false");
  await market();
  await expect(
    card().getByRole("button", { name: /^(启用|Enable)$/ }),
  ).toBeVisible();
  await capture("restart-detection");
  result.checks.push("restart-persistence");
  await resizeNativeWorkbench(app, page, 1440, 960);
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "语言", exact: true }).hover();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Account menu", exact: true }),
  ).toBeVisible();
  await openPlugins();
  await market();
  await expect(
    page.getByRole("textbox", { name: "Search skills" }),
  ).toBeVisible();
  await capture("english-market");
  await page.getByRole("tab", { name: "Installed", exact: true }).click();
  await page.getByRole("tab", { name: /^Skills\s*\d/ }).click();
  await expect(page.locator(".skill-library-list")).toContainText("Disabled");
  await page.getByRole("button", { name: "Add", exact: true }).press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(
    page.getByRole("menuitem", {
      name: "Install plugin package…",
      exact: true,
    }),
  ).toBeVisible();
  await capture("english-add-menu");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  result.checks.push("english-locale", "escape-menu");
  await market();
  const sourceControl = () =>
    page.getByRole("combobox", { name: "Skill market source", exact: true });
  if (!live) {
    await page
      .locator(".skill-market")
      .getByRole("textbox")
      .fill("offline-fixture");
    await expect(
      page.locator(".skill-market-grid .yomni-catalog-card"),
    ).toHaveCount(0);
    await expect(page.locator(".skill-market-loading")).toHaveCount(0);
    await page.locator(".skill-market").getByRole("textbox").fill("");
    await expect(page.getByRole("status")).toContainText(
      "The online directory is unavailable",
    );
  }
  await sourceControl().click();
  await capture("market-source-menu-light");
  await page.getByRole("option", { name: "SkillHub", exact: true }).click();
  const hubCards = () => page.locator(".skill-market-grid .yomni-catalog-card");
  await expect(hubCards()).toHaveCount(50, { timeout: 25000 });
  await expect(page.getByRole("status")).toHaveCount(0);
  if (live) {
    await expect
      .poll(() =>
        hubCards()
          .locator("img")
          .evaluateAll(
            (images) =>
              images.filter((image) => image.complete && image.naturalWidth > 0)
                .length,
          ),
      )
      .toBeGreaterThan(0);
    await hubCards().first().locator(".skill-market-stat").first().hover();
    await expect(page.getByRole("tooltip")).toBeVisible();
    await capture("skillhub-statistic-tooltip", true);
    await page.keyboard.press("Escape");
    result.checks.push("real-market-icons-and-statistic-tooltip");
  }
  await capture("skillhub-market-light");
  result.catalogCounts.skillhubInitial = await hubCards().count();
  if (!live) {
    // Multiple entries with no repository URL must not be grouped together.
    await hubCards().first().locator(".yomni-catalog-card-open").press("Enter");
    const detail = page.locator(".skill-market-detail");
    await expect(detail).toBeVisible();
    await expect(detail.locator(".skill-related")).toHaveCount(0);
    await detail.locator(".yomni-extension-back").click();
    await expect(hubCards()).toHaveCount(50);
    result.checks.push("missing-repository-does-not-group-skills");
  }
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  if (live)
    await expect
      .poll(() => hubCards().count(), { timeout: 25000 })
      .toBeGreaterThan(50);
  else await expect(hubCards()).toHaveCount(51);
  result.catalogCounts.skillhubLoaded = await hubCards().count();
  await page
    .locator(".skill-market")
    .getByRole("textbox")
    .fill(live ? "dev-god" : "hub design");
  const hubResult = live
    ? page.locator('[id="skill-market-skillhub:ake/dev-god"]')
    : hubCards().first();
  await expect(installButton(hubResult)).toBeVisible({ timeout: 25000 });
  const hubName = await hubResult.locator(".yomni-card-title").innerText();
  const hubCard = () =>
    hubCards()
      .filter({
        has: page.getByRole("button", { name: hubName, exact: true }),
      })
      .first();
  await hubCard()
    .getByRole("button", { name: hubName, exact: true })
    .press("Enter");
  await expect(
    page.getByRole("link", { name: "View in market" }),
  ).toHaveAttribute("href", /www\.skillhub\.cn\/skills\//);
  await expect(
    page.locator('.skill-market-detail a[href^="https://github.com/"]'),
  ).toHaveCount(0);
  await capture("skillhub-detail");
  await page.locator(".yomni-extension-back").click();
  await installButton(hubCard()).click();
  await waitForInstall("skillhub-review");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Enable now", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    hubCard().getByRole("button", { name: "Installed", exact: true }),
  ).toBeVisible();
  const hubIcon = await hubCard().locator("img").getAttribute("src");
  assert.ok(hubIcon);
  const installedHub = () =>
    page
      .locator(".skill-library-list .yomni-extension-catalog-item")
      .filter({ has: page.locator(`img[src=${JSON.stringify(hubIcon)}]`) })
      .first();
  await page.getByRole("tab", { name: "Installed", exact: true }).click();
  await page.getByRole("tab", { name: /^Skills\s*\d/ }).click();
  await expect(installedHub()).toBeVisible();
  await expect
    .poll(() =>
      installedHub()
        .locator("img")
        .evaluate((image) => image.complete && image.naturalWidth > 0),
    )
    .toBe(true);
  for (const dark of [false, true]) {
    await call("appearance", "setMode", { mode: dark ? "dark" : "light" });
    await resizeNativeWorkbench(app, page, dark ? 760 : 1280, 850);
    await capture(`installed-artwork-${dark ? "dark-760" : "light"}`);
    await installedHub().locator(".yomni-catalog-card-open").press("Enter");
    await expect(page.locator(".skill-library-detail img")).toHaveAttribute(
      "src",
      hubIcon,
    );
    await capture(`installed-artwork-detail-${dark ? "dark-760" : "light"}`);
    await verifyInstalledInstructions(
      `installed-body-${dark ? "dark-760" : "light"}`,
      "Review the interface.",
    );
    await page.locator(".yomni-extension-back").click();
  }
  result.checks.push("installed-market-artwork-and-details");
  result.checks.push(
    "market-source-switch",
    "skillhub-search-and-pagination",
    "skillhub-download-install-enable",
  );
  await quit();
  const installedCatalog = join(
    profile,
    "data/plugins/storage/yomni.skills/catalog.json",
  );
  if (!live) {
    const old = JSON.parse(await readFile(installedCatalog, "utf8"));
    const record = old.installed.find((item) => item.iconUrl === hubIcon);
    assert.ok(record);
    delete record.iconUrl;
    await writeFile(installedCatalog, JSON.stringify(old));
  }
  await launch();
  await page.getByRole("tab", { name: "Installed", exact: true }).click();
  await page.getByRole("tab", { name: /^Skills\s*\d/ }).click();
  await expect(installedHub()).toBeVisible();
  await capture("installed-artwork-restart");
  result.checks.push("installed-market-artwork-restart");
  if (!live) {
    const restored = JSON.parse(await readFile(installedCatalog, "utf8"));
    assert.ok(restored.installed.some((item) => item.iconUrl === hubIcon));
    result.checks.push("legacy-installed-artwork-restored-without-reinstall");
  }
  await page.getByRole("tab", { name: "Discover", exact: true }).click();
  await page.getByRole("tab", { name: "Skills", exact: true }).click();
  await expect(sourceControl()).toHaveText("SkillHub");
  await expect(hubCards()).toHaveCount(50, { timeout: 25000 });
  await page
    .locator(".skill-market")
    .getByRole("textbox")
    .fill(live ? "dev-god" : "hub design");
  await expect(
    hubCard().getByRole("button", { name: "Installed", exact: true }),
  ).toBeVisible({ timeout: 25000 });
  await capture("skillhub-restart");
  for (const dark of [true, false]) {
    await call("appearance", "setMode", { mode: dark ? "dark" : "light" });
    await resizeNativeWorkbench(app, page, 760, 850);
    await page.bringToFront();
    await expect
      .poll(() => page.evaluate(() => document.hasFocus()))
      .toBe(true);
    await sourceControl().focus();
    await expect(sourceControl()).toBeFocused();
    await sourceControl().press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await capture(`market-source-menu-${dark ? "dark" : "light"}-760`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(sourceControl()).toHaveText("SkillHub");
  }
  await page.locator(".skill-market").getByRole("textbox").fill("");
  await sourceControl().press("Enter");
  await page.getByRole("option", { name: "Skills.sh", exact: true }).click();
  await expectOnlineCatalog();
  result.checks.push(
    "market-source-persistence",
    "market-source-theme-and-keyboard",
  );
  if (live) {
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("yomni.open-settings")),
    );
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: "General", exact: true })
      .click();
    await page.getByRole("combobox", { name: /language/i }).click();
    await page.getByRole("option", { name: /中文/ }).click();
    await openPlugins();
    await market();
    await page
      .getByRole("combobox", { name: "技能市场源", exact: true })
      .click();
    await page.getByRole("option", { name: "SkillHub", exact: true }).click();
    await expect(hubCards()).toHaveCount(50, { timeout: 25000 });
    await resizeNativeWorkbench(app, page, 1280, 850);
    await capture("skillhub-market-chinese-light");
    await hubCards()
      .first()
      .click({ position: { x: 8, y: 8 } });
    await capture("skillhub-detail-chinese-light");
    await page.locator(".yomni-extension-back").click();
    await call("appearance", "setMode", { mode: "dark" });
    await resizeNativeWorkbench(app, page, 760, 850);
    await capture("skillhub-market-chinese-dark-760");
  }
  assert.deepEqual(result.pageErrors, []);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) {
    result.ui = await page
      .locator("body")
      .ariaSnapshot()
      .catch(() => "");
    await capture("failure").catch(() => {});
  }
  process.exitCode = 1;
} finally {
  if (app) await quit().catch(() => {});
  await auth.close();
  if (artworkServer) await new Promise((done) => artworkServer.close(done));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "native.log"), logs.join(""));
  console.log(JSON.stringify(result, null, 2));
}
