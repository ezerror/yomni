import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { nativeContributionCall } from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

// --management --external-plugins <directory> advertises a patch for each
// matching bundled package. Only the isolated metadata response is changed.
export async function mockUpdates(plugins) {
  const lock = JSON.parse(await readFile("plugin-packages/lock.json", "utf8"));
  const updates = [];
  for (const { package: pkg, declaration } of plugins) {
    const installed = lock.plugins.find((entry) => entry.id === pkg.yomni.id);
    if (!installed) continue;
    const [major, minor, patch] = installed.version.split(".");
    pkg.version = [major, minor, Number.parseInt(patch, 10) + 1].join(".");
    updates.push({
      id: installed.id,
      name: declaration.locales?.["zh-CN"]?.name ?? declaration.title,
      current: installed.version,
      next: pkg.version,
    });
  }
  assert.ok(updates.length, "Provide at least one bundled plugin declaration");
  return updates;
}

export async function verifyPluginManagement({
  app,
  page,
  capture,
  mode,
  english,
  updates,
  result,
}) {
  const catalog = async () =>
    (
      await nativeContributionCall(
        page,
        ["yomni.app-shell.workspace"],
        "pluginCatalog",
        "list",
        {},
      )
    ).plugins;
  const installed = await catalog();
  const members = new Set(
    installed.flatMap(
      ({ manifest }) => manifest.bundle?.members.map(({ id }) => id) ?? [],
    ),
  );
  const visible = installed.filter(
    ({ manifest }) =>
      manifest.kind !== "skill" &&
      (manifest.bundle || !members.has(manifest.id)),
  );
  const cards = page.locator(".market-catalog-grid .yomni-catalog-card");
  const open = ".yomni-catalog-card-open";
  const search = page.locator(
    ".market-browser .extension-collection-toolbar input",
  );
  const back = page.locator(".yomni-extension-back");
  const heading = page.locator(".yomni-extension-identity-copy h1");
  const tab = (name) => page.getByRole("tab", { name, exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const preferences = async (list, alphabetical) => {
    await expect(button(list ? "列表视图" : "网格视图")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      button(alphabetical ? "名称排序" : "默认顺序"),
    ).toHaveAttribute("aria-pressed", String(alphabetical));
  };
  result.updates = updates;
  result.layout = {};
  const misaligned = [];
  const baselines = new Map();
  async function checkPage(name, count, columns) {
    await expect(cards).toHaveCount(count, { timeout: 15_000 });
    await capture(name);
    const layout = await page
      .locator(".plugin-settings-view")
      .evaluate((view) => {
        function edges(el) {
          const { left, right, top } = el.getBoundingClientRect();
          return { left, right, top };
        }
        const header = edges(
          view.querySelector(
            ".plugin-settings-header > .yomni-settings-heading",
          ),
        );
        const browser = edges(view.querySelector(".market-browser"));
        const row = [
          ...view.querySelectorAll(".market-catalog-grid .yomni-catalog-card"),
        ].map(edges);
        const first = row.filter((card) => Math.abs(card.top - row[0].top) < 1);
        const containers = [];
        for (
          let el = view;
          el;
          el = el.parentElement ?? el.getRootNode().host
        ) {
          const { overflowY, scrollbarGutter } = getComputedStyle(el);
          containers.push({
            tag: el.tagName,
            className: el.className,
            overflowY,
            scrollbarGutter,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            offsetWidth: el.offsetWidth,
            clientWidth: el.clientWidth,
          });
        }
        return {
          width: innerWidth,
          containers,
          header,
          browser,
          columns: first.length,
          start: first.at(0),
          end: first.at(-1),
        };
      });
    result.layout[name] = layout;
    const { width, header, browser, start, end } = layout;
    const previous = baselines.get(width) ?? layout;
    baselines.set(width, previous);
    const aligned = (a, b) => {
      if (Math.abs(a - b) > 1) misaligned.push({ name, a, b });
    };
    aligned(header.top, previous.header.top);
    aligned(browser.top, previous.browser.top);
    for (const edge of ["left", "right"]) {
      aligned(browser[edge], header[edge]);
      aligned(previous.header[edge], header[edge]);
    }
    assert.equal(layout.columns, Math.min(count, columns), name);
    if (count) aligned(start.left, header.left);
    if (count >= columns) aligned(end.right, header.right);
  }
  async function checkUpdateControls() {
    const check = button("检查更新");
    const auto = page.getByRole("switch", { name: "自动更新", exact: true });
    await expect(auto).toHaveAttribute("aria-checked", "false");
    await check.click();
    await expect(check).toBeEnabled();
    await expect(auto).toHaveAttribute("aria-checked", "false");
    await expect(cards).toHaveCount(updates.length);
  }

  await tab("发现").click();
  await tab("插件").click();
  const discoveryCount = Math.min(result.entries, 48);
  await expect(cards).toHaveCount(discoveryCount, { timeout: 30_000 });
  if (!updates.length) {
    await checkPage("synthetic-discover", discoveryCount, 4);
    await tab("更新").click();
    await checkUpdateControls();
    await expect(page.getByText("暂无可用更新", { exact: true })).toBeVisible();
    await checkPage("updates-empty", 0, 4);
    await mode("dark");
    await resizeNativeWorkbench(app, page, 760, 850);
    await checkPage("updates-empty-dark-narrow", 0, 2);
    await tab("发现").click();
    await checkPage("synthetic-discover-dark-narrow", discoveryCount, 2);
    assert.deepEqual(misaligned, []);
    return;
  }
  await checkPage("discover-light", discoveryCount, 4);
  await tab("已安装").click();
  await checkPage("installed-light", visible.length, 4);
  const states = page
    .getByRole("tablist", { name: "插件状态" })
    .getByRole("tab");
  await expect(states.first()).toContainText("所有状态");
  if ((await states.count()) > 2) {
    const state = states.nth(1);
    const count = Number(await state.locator("small").textContent());
    await state.click();
    await expect(cards).toHaveCount(count);
    await states.first().click();
    await expect(cards).toHaveCount(visible.length);
  }
  const bundle = cards.filter({ hasText: "开发工具包" });
  await expect(bundle.getByRole("switch")).toBeVisible();
  const checked = await bundle.getByRole("switch").getAttribute("aria-checked");
  await search.fill("yomni.git");
  await expect(cards).toHaveCount(1);
  await expect(bundle).toBeVisible();
  await checkPage("installed-member-search", 1, 4);
  await bundle.locator(open).press("Enter");
  await expect(heading).toHaveText("开发工具包");
  await expect(
    page.locator(".yomni-extension-identity-actions").getByRole("switch"),
  ).toBeVisible();
  const member = page
    .locator(".extension-list .yomni-extension-catalog-item")
    .filter({ hasText: "变更审查" });
  await expect(member.getByRole("switch")).toBeVisible();
  const bundleSearch = page.getByRole("textbox", { name: "搜索包内插件" });
  await expect(bundleSearch).toHaveValue("");
  await expect(
    page.locator(".yomni-extension-identity-icon .market-cover"),
  ).toBeVisible();
  await expect(
    member.locator(".yomni-catalog-card-cover .market-cover"),
  ).toBeVisible();
  await capture("installed-bundle");
  await button("列表视图").click();
  await expect(
    member.locator(".yomni-catalog-card-icon .market-cover"),
  ).toBeVisible();
  await bundleSearch.fill("变更审查");
  await expect(cards).toHaveCount(1);
  await bundleSearch.press("Enter");
  const details = page.getByRole("dialog", { name: "变更审查" });
  await expect(details).toBeVisible();
  await expect(details.locator(".yomni-extension-access-catalog")).toHaveCount(
    0,
  );
  await capture("installed-member");
  await details.getByRole("button", { name: "关闭" }).click();
  await expect(details).toHaveCount(0);
  await expect(heading).toHaveText("开发工具包");
  await expect(bundleSearch).toHaveValue("变更审查");
  await expect(member.locator(open)).toBeFocused();
  await preferences(true, false);
  await button("网格视图").click();
  await back.click();
  await expect(search).toHaveValue("yomni.git");
  await expect(bundle.locator(open)).toBeFocused();
  await expect(bundle.getByRole("switch")).toHaveAttribute(
    "aria-checked",
    checked,
  );
  await search.clear();
  await expect(cards).toHaveCount(visible.length);
  await tab(/^技能/).click();
  await expect(
    page.getByRole("textbox", { name: "搜索已安装的技能" }),
  ).toBeVisible();
  await expect(page.locator(".market-loading")).toHaveCount(0);
  result.skills = await cards.count();
  await checkPage("installed-skills", result.skills, 4);
  if (result.skills) {
    await expect(cards.first().getByRole("switch")).toBeVisible();
    await cards.first().locator(open).click();
    await expect(page.locator(".skill-library-detail")).toBeVisible();
    await capture("installed-skill-detail");
    await back.click();
    await expect(cards).toHaveCount(result.skills);
  } else await expect(page.getByText(/暂无技能/)).toBeVisible();
  await tab(/^插件(?:\s|\d|$)/).click();
  await expect(cards).toHaveCount(visible.length);
  await button("列表视图").click();
  await button("默认顺序").click();
  await checkPage("installed-list", visible.length, 1);
  await tab("发现").click();
  await preferences(true, true);
  await checkPage("discover-list", discoveryCount, 1);
  await tab("更新").click();
  await checkUpdateControls();
  await preferences(true, true);
  await checkPage("updates-list", updates.length, 1);
  await button("网格视图").click();
  await button("名称排序").click();
  await checkPage("updates-light", updates.length, 4);
  for (const item of updates) {
    const card = cards.filter({ has: button(item.name) });
    await expect(card.locator(".market-version-change")).toHaveText(
      `v${item.current} → v${item.next}`,
    );
    await expect(
      card.getByRole("button", { name: "更新", exact: true }),
    ).toBeVisible();
  }
  await cards.first().locator(open).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await capture("updates-detail");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await mode("dark");
  await checkPage("updates-dark", updates.length, 4);
  await tab("已安装").click();
  await preferences(false, false);
  await checkPage("installed-dark", visible.length, 4);
  await resizeNativeWorkbench(app, page, 760, 850);
  await checkPage("installed-dark-narrow", visible.length, 2);
  await tab("更新").click();
  await checkPage("updates-dark-narrow", updates.length, 2);
  await tab("发现").click();
  await checkPage("discover-dark-narrow", discoveryCount, 2);
  await resizeNativeWorkbench(app, page, 1440, 960);
  await english();
  await tab("Installed").click();
  await checkPage("installed-en-dark", visible.length, 4);
  await tab("Updates").click();
  await checkPage("updates-en-dark", updates.length, 4);
  await mode("light");
  await resizeNativeWorkbench(app, page, 760, 850);
  await checkPage("updates-en-light-narrow", updates.length, 2);
  await button("List view").click();
  await checkPage("updates-list-en-light-narrow", updates.length, 1);
  await tab("Installed").click();
  await checkPage("installed-list-en-light-narrow", visible.length, 1);
  await button("Grid view").click();
  await checkPage("installed-en-light-narrow", visible.length, 2);
  const state = (items) =>
    items
      .map(({ manifest, enabled }) => [manifest.id, manifest.version, enabled])
      .sort();
  assert.deepEqual(state(await catalog()), state(installed));
  assert.deepEqual(misaligned, []);
}
