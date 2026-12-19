import { hostStyles } from "../../../tools/test-host-styles.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
const root = resolve(import.meta.dirname, "..");
const storage = await mkdtemp(join(tmpdir(), "yomni-channels-ui-"));
await build({
  entryPoints: [join(root, "tests/fixture.ts")],
  outfile: join(storage, "fixture.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
});
const require = createRequire(import.meta.url);
const controller = new AbortController(),
  listeners = new Set();
const changed = () => {
  for (const response of listeners) response.write("data: changed\n\n");
};
const { ui, runtime } = await require(
  join(storage, "fixture.cjs"),
).createFixture(join(storage, "channels.json"), changed, controller.signal);
let theme = "light",
  locale = "en",
  opened = "";
const context = {
  projectId: "default",
  sessionId: "",
  runId: "fixture",
  signal: controller.signal,
};
const snapshot = async () => ({
  locale,
  theme: { mode: theme, accent: "#ef6624", colors: {} },
  view: await ui.render(
    { id: ui.id, locale, projectId: "default", sessionId: "" },
    context,
  ),
});
const driver = await build({
  plugins: [hostStyles],
  entryPoints: [join(root, "tests/browser-host.tsx")],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  external: ["/workbench.js"],
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "silent",
});
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/changes") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": ready\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === "/driver.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(driver.outputFiles[0].contents);
      return;
    }
    if (req.url === "/workbench.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(await readFile(join(root, "dist/ui/main.js")));
      return;
    }
    if (req.url === "/open") {
      opened = body;
      res.end("ok");
      return;
    }
    if (req.url === "/action") await ui.act(JSON.parse(body), context);
    if (req.url === "/theme") {
      theme = body;
      changed();
    }
    if (req.url === "/locale") {
      locale = body;
      changed();
    }
    if (["/snapshot", "/action", "/theme", "/locale"].includes(req.url)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(await snapshot()));
      return;
    }
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      '<style>html,body,#root{height:100%;width:100%;margin:0;overflow:hidden}</style><div id="root"></div><script type="module" src="/driver.js"></script>',
    );
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1080, height: 800 },
    timezoneId: "Asia/Shanghai",
  });
  const errors = [];
  page.on("pageerror", (error) => {
    console.error(error);
    errors.push(error.message);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  await mkdir(join(root, "artifacts"), { recursive: true });
  const capture = async (name) => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll(".yomni-dialog,.yomni-popover-morph")]
            .filter((node) => node.getBoundingClientRect().width > 0)
            .every((node) => Number(getComputedStyle(node).opacity) > 0.999),
        ),
      )
      .toBe(true);
    await page.waitForTimeout(350);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    const overflow = await page
      .locator(
        ".channels-accounts, .channels-catalog, .channels-metadata, .channels-card-actions, .channels-editor form",
      )
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (node) =>
              node.clientWidth && node.scrollWidth - node.clientWidth > 1,
          )
          .map((node) => node.className),
      );
    assert.deepEqual(
      overflow,
      [],
      name + ": channel content must fit its container",
    );
    await page.screenshot({
      path: join(root, `artifacts/${name}.png`),
      animations: "disabled",
    });
  };
  const expectEmptyState = async (title, action) => {
    const state = page.locator(".channels-grid > .yomni-collection-state");
    await expect(state).toBeVisible();
    await expect(state).toHaveClass(/yomni-collection-state-fill/);
    await expect(state).toHaveClass(/yomni-collection-state-outlined/);
    await expect(
      state.locator(".yomni-collection-state-icon svg"),
    ).toBeVisible();
    await expect(state.getByText(title, { exact: true })).toBeVisible();
    const button = state.getByRole("button", { name: action, exact: true });
    await expect(button).toBeVisible();
    const bounds = await button.boundingBox();
    assert.ok(
      bounds && bounds.height >= 24 && bounds.height <= 34,
      `Empty-state action must keep compact height, received ${bounds?.height}`,
    );
    assert.ok(
      bounds.width > bounds.height + 16,
      "Empty-state action must keep its natural horizontal proportions",
    );
    const titleBounds = await state.locator("strong").boundingBox();
    assert.ok(
      titleBounds && titleBounds.height <= 24,
      "Empty-state text must not stretch into an oversized grid track",
    );
    await expect(page.locator(".yomni-catalog-card")).toHaveCount(0);
    return { state, button };
  };
  await page.goto(base);
  await expect(
    page.getByRole("heading", { name: "Channels", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Team assistant", { exact: true })).toBeVisible();
  await capture("channels-list-light");
  const channel = page.getByRole("button", {
    name: "Team assistant",
    exact: true,
  });
  const search = page.getByLabel("Search channels", { exact: true });
  await search.fill("team");
  await channel.press("Enter");
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(channel).toBeFocused();
  await expect(search).toHaveValue("team");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  assert.ok(
    !(await page.content()).includes("this-token-must-never-reach-the-page"),
  );
  const originalTeam = (await runtime.store.accounts()).find(
    (account) => account.name === "Team assistant",
  );
  const editTeam = page.getByRole("button", {
    name: "Edit Team assistant",
    exact: true,
  });
  await expect(editTeam).toBeVisible();
  await editTeam.click();
  await expect(
    page.getByRole("dialog", { name: "Edit channel", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Team assistant",
  );
  await expect(page.getByLabel("Bot Token", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Bot Token", { exact: true })).toHaveAttribute(
    "placeholder",
    "Saved, leave blank to keep",
  );
  await page.getByLabel("Name", { exact: true }).fill("Team assistant edited");
  await expect(
    page.getByRole("combobox", { name: "Messages to read", exact: true }),
  ).toContainText("All messages");
  await expect(
    page.getByRole("combobox", { name: "Reply when", exact: true }),
  ).toContainText("Every message");
  await page
    .getByLabel("Reply limits", { exact: true })
    .fill(JSON.stringify({ reply_timeout: 20, typing_keepalive_interval: 0 }));
  await page.getByLabel("History limit", { exact: true }).fill("3");
  await page
    .getByRole("combobox", { name: "Messages to read", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Mentions and recent context", exact: true })
    .click();
  await capture("channels-reply-policy-light");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Edit Team assistant edited", exact: true })
    .click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Team assistant edited",
  );
  await expect(page.getByLabel("Bot Token", { exact: true })).toHaveValue("");
  assert.deepEqual(
    JSON.parse(
      await page.getByLabel("Reply limits", { exact: true }).inputValue(),
    ),
    { reply_timeout: 20, typing_keepalive_interval: 0 },
  );
  await expect(page.getByLabel("History limit", { exact: true })).toHaveValue(
    "3",
  );
  await expect(
    page.getByRole("combobox", { name: "Messages to read", exact: true }),
  ).toContainText("Mentions and recent context");
  const updatedTeam = (await runtime.store.accounts()).find(
    (account) => account.id === originalTeam.id,
  );
  assert.equal(updatedTeam.name, "Team assistant edited");
  assert.equal(
    updatedTeam.fields.bot_token,
    "this-token-must-never-reach-the-page",
  );
  assert.ok(
    !(await page.content()).includes("this-token-must-never-reach-the-page"),
  );
  await capture("channels-edit-from-list-light");
  await page.getByLabel("Name", { exact: true }).fill("Team assistant");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit Team assistant", exact: true }),
  ).toBeVisible();
  assert.equal(
    (await runtime.store.accounts()).find(
      (account) => account.id === originalTeam.id,
    ).name,
    "Team assistant",
  );
  await page
    .getByLabel("Search channels", { exact: true })
    .fill("no-channel-matches-this-query");
  let empty = await expectEmptyState("No matching channels", "Clear filters");
  await capture("channels-search-empty-light");
  await empty.button.click();
  await expect(page.getByLabel("Search channels", { exact: true })).toHaveValue(
    "",
  );
  await expect(page.getByText("Team assistant", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /All channels/ }).click();
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(10);
  const group = page.locator(".channels-catalog-group");
  await expect(
    group
      .filter({ hasText: "Scan to connect" })
      .getByRole("button", { name: "WeChat", exact: true }),
  ).toBeVisible();
  await expect(
    group
      .filter({ hasText: "Connect with credentials" })
      .getByRole("button", { name: "Telegram", exact: true }),
  ).toBeVisible();
  await search.fill("Telegram");
  await expect(group).toHaveCount(1);
  await expect(
    group.getByRole("button", { name: "Telegram", exact: true }),
  ).toBeVisible();
  await search.press("Escape");
  await expect(group).toHaveCount(2);
  await capture("channels-catalog-light");
  await page
    .getByLabel("Search channels", { exact: true })
    .fill("no-catalog-matches-this-query");
  empty = await expectEmptyState("No matching channels", "Clear filters");
  await capture("channels-catalog-search-empty-light");
  await empty.button.click();
  await expect(page.getByLabel("Search channels", { exact: true })).toHaveValue(
    "",
  );
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(10);
  await page.getByRole("tab", { name: /Connections/ }).click();
  await page
    .getByRole("button", { name: "Team assistant", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Team assistant" }),
  ).toBeVisible();
  await capture("channels-detail-light");
  await page
    .getByRole("button", { name: "Open conversation", exact: true })
    .click();
  await expect.poll(() => opened).toBe("fixture-session");
  await page.getByRole("button", { name: "Channel actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Reconnect", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Remove channel", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Edit channel", exact: true }),
  ).toHaveCount(0);
  await capture("channels-menu-light");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit channel", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByLabel("Bot Token", { exact: true })).toHaveValue("");
  await capture("channels-editor-light");
  await page.getByRole("combobox", { name: "Agent", exact: true }).click();
  await page
    .getByRole("option", { name: "Research assistant", exact: true })
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await runtime.store.accounts()).find(
      (account) => account.name === "Team assistant",
    ).executor.id,
    "research",
  );
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Add channel", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("button", { name: "Generate QR code", exact: true })
    .click();
  await expect(page.getByAltText("Channel connection QR code")).toBeVisible();
  await capture("channels-qr-light");
  await expect(
    page.getByText("Account connected. Save to start receiving messages."),
  ).toBeVisible({ timeout: 12000 });
  await page.getByLabel("Name", { exact: true }).fill("Personal assistant");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Personal assistant", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Edit Personal assistant", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Edit channel", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Personal assistant",
  );
  await expect(page.getByLabel("Token", { exact: true })).toHaveValue("");
  await capture("channels-reopen-saved-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.request.post(`${base}/theme`, { data: "dark" });
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await expect(
    page.getByRole("heading", { name: "通道", exact: true }),
  ).toBeVisible();
  await capture("channels-list-dark-zh");
  await page.getByLabel("搜索通道", { exact: true }).fill("没有匹配的测试搜索");
  empty = await expectEmptyState("没有匹配的通道", "清除筛选");
  await capture("channels-search-empty-dark-zh");
  await empty.button.click();
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(2);
  await page.setViewportSize({ width: 560, height: 760 });
  await capture("channels-list-narrow-dark");
  const narrowEdit = page.getByRole("button", {
    name: "编辑 Team assistant",
    exact: true,
  });
  await expect(narrowEdit).toBeVisible();
  await narrowEdit.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "编辑通道", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("名称", { exact: true })).toHaveValue(
    "Team assistant",
  );
  await capture("channels-edit-from-list-narrow-dark");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "添加通道", exact: true }).click();
  await capture("channels-editor-narrow-dark");
  await page.getByRole("combobox", { name: "通道", exact: true }).click();
  await capture("channels-select-narrow-dark");
  await page.getByRole("option", { name: "MQTT", exact: true }).click();
  await capture("channels-mqtt-narrow-dark");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const name of ["Team assistant", "Personal assistant"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("button", { name: "通道操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "移除通道", exact: true }).click();
    const removal = page.getByRole("dialog", { name: "移除通道", exact: true });
    await expect(removal).toBeVisible();
    await expect(removal.getByText(name, { exact: true })).toBeVisible();
    await removal.getByRole("button", { name: "移除", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
      0,
    );
  }
  assert.equal(
    (await runtime.store.accounts()).length,
    0,
    "Both accounts must be removed through the UI",
  );
  empty = await expectEmptyState("尚未连接通道", "添加通道");
  await capture("channels-empty-narrow-dark");
  await empty.button.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "添加通道", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /所有通道/ }).click();
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(10);
  await page.getByLabel("搜索通道", { exact: true }).fill("目录无结果测试");
  empty = await expectEmptyState("没有匹配的通道", "清除筛选");
  await capture("channels-catalog-search-empty-narrow-dark");
  await empty.button.click();
  await expect(page.locator(".yomni-catalog-card")).toHaveCount(10);
  await page.getByRole("tab", { name: /连接/ }).click();
  await expectEmptyState("尚未连接通道", "添加通道");
  await page.setViewportSize({ width: 1080, height: 800 });
  await capture("channels-empty-dark-zh");
  await page.request.post(`${base}/theme`, { data: "light" });
  await page.request.post(`${base}/locale`, { data: "en" });
  empty = await expectEmptyState("No channels connected", "Add channel");
  await capture("channels-empty-light");
  await empty.button.click();
  await expect(
    page.getByRole("dialog", { name: "Add channel", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(errors, []);
  await empty.button.click();
  await page.getByRole("combobox", { name: "Channel", exact: true }).click();
  await page.getByRole("option", { name: "Discord", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Discord defaults");
  await page
    .getByLabel("Bot Token", { exact: true })
    .fill("discord-fixture-token");
  await expect(
    page.getByRole("switch", { name: "Allow all channels", exact: true }),
  ).toBeChecked();
  await capture("channels-discord-defaults-light");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const discord = (await runtime.store.accounts()).find(
    (item) => item.name === "Discord defaults",
  );
  assert.equal(
    discord.fields.allow_all_channels,
    true,
    "The visible default is persisted without touching the switch",
  );
  await page
    .getByRole("button", { name: "Edit Discord defaults", exact: true })
    .click();
  const allowAll = page.getByRole("switch", {
    name: "Allow all channels",
    exact: true,
  });
  await expect(allowAll).toBeChecked();
  await allowAll.click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await runtime.store.accounts()).find((item) => item.id === discord.id)
      .fields.allow_all_channels,
    false,
  );
  await page
    .getByRole("button", { name: "Edit Discord defaults", exact: true })
    .click();
  await expect(
    page.getByRole("switch", { name: "Allow all channels", exact: true }),
  ).not.toBeChecked();
  await page.request.post(`${base}/theme`, { data: "dark" });
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await expect(
    page.getByRole("switch", { name: "允许所有频道", exact: true }),
  ).not.toBeChecked();
  await capture("channels-discord-restricted-dark-zh");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(errors, []);
  await page.request.post(`${base}/theme`, { data: "light" });
  await page.request.post(`${base}/locale`, { data: "en" });
  await page.setViewportSize({ width: 1080, height: 800 });
  for (const kind of ["Discord", "Telegram"]) {
    const name = `${kind} proxy credentials`;
    const key = kind.toLowerCase();
    const proxyAddress = "http://127.0.0.1:9/";
    const credentials = {
      initial: [
        `browser-${key}-proxy-user-one`,
        `browser-${key}-proxy-pass-one`,
      ],
      replacement: [
        `browser-${key}-proxy-user-two`,
        `browser-${key}-proxy-pass-two`,
      ],
      embedded: [
        `browser-${key}-embedded-user`,
        `browser-${key}-embedded-pass`,
      ],
      explicit: [
        `browser-${key}-explicit-user`,
        `browser-${key}-explicit-pass`,
      ],
    };
    const markers = Object.values(credentials).flat();
    const withCredentials = ([user, password]) => {
      const url = new URL(proxyAddress);
      url.username = user;
      url.password = password;
      return url.toString();
    };
    const saveAndReopen = async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page
        .getByRole("button", { name: `Edit ${name}`, exact: true })
        .click();
      await expect(
        page.getByRole("dialog", { name: "Edit channel", exact: true }),
      ).toBeVisible();
    };
    const assertSavedProxy = async (pair, stage) => {
      const stored = (await runtime.store.accounts()).find(
        (account) => account.name === name,
      );
      assert(stored);
      assert.equal(stored.enabled, false);
      assert.equal(
        stored.fields.http_proxy,
        proxyAddress,
        `${kind}: ${stage} stores the sanitized proxy address`,
      );
      assert.equal(
        stored.fields.http_proxy_auth,
        pair.join(":"),
        `${kind}: ${stage} preserves effective backend credentials`,
      );
      const response = await page.request.get(`${base}/snapshot`);
      const publicView = await response.json();
      const publicAccount = publicView.view.data.accounts.find(
        (account) => account.name === name,
      );
      assert(publicAccount.secretKeys.includes("http_proxy_auth"));
      const dom = await page.content();
      const inputs = await page
        .locator("input,textarea")
        .evaluateAll((nodes) => nodes.map((node) => node.value));
      for (const marker of markers) {
        assert(
          !JSON.stringify(publicView).includes(marker),
          `${kind}: ${stage} snapshot hides saved proxy credentials`,
        );
        assert(
          !dom.includes(marker),
          `${kind}: ${stage} editor DOM hides saved proxy credentials`,
        );
        assert(
          inputs.every((value) => !value.includes(marker)),
          `${kind}: ${stage} reopened form values hide saved proxy credentials`,
        );
      }
      await expect(page.getByLabel("HTTP Proxy", { exact: true })).toHaveValue(
        proxyAddress,
      );
      const auth = page.getByLabel("Proxy credentials", { exact: true });
      await expect(auth).toHaveValue("");
      await expect(auth).toHaveAttribute("type", "password");
      await expect(auth).toHaveAttribute(
        "placeholder",
        "Saved, leave blank to keep",
      );
    };
    await page
      .getByRole("button", { name: "Add channel", exact: true })
      .click();
    await page.getByRole("combobox", { name: "Channel", exact: true }).click();
    await page.getByRole("option", { name: kind, exact: true }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page
      .getByLabel("Bot Token", { exact: true })
      .fill(`${key}-proxy-fixture-token`);
    await page.getByRole("switch", { name: "Enabled", exact: true }).click();
    await expect(
      page.getByLabel("Proxy credentials", { exact: true }),
    ).toHaveValue("");
    await page
      .getByLabel("HTTP Proxy", { exact: true })
      .fill(withCredentials(credentials.initial));
    await saveAndReopen();
    await assertSavedProxy(credentials.initial, "initial embedded URL");
    await capture(`channels-${key}-proxy-saved-light`);
    await saveAndReopen();
    await assertSavedProxy(credentials.initial, "unchanged save");
    await page
      .getByLabel("HTTP Proxy", { exact: true })
      .fill(withCredentials(credentials.replacement));
    await saveAndReopen();
    await assertSavedProxy(credentials.replacement, "replacement embedded URL");
    await page
      .getByLabel("HTTP Proxy", { exact: true })
      .fill(withCredentials(credentials.embedded));
    await page
      .getByLabel("Proxy credentials", { exact: true })
      .fill(credentials.explicit.join(":"));
    await saveAndReopen();
    await assertSavedProxy(credentials.explicit, "explicit auth precedence");
    await page.request.post(`${base}/theme`, { data: "dark" });
    await capture(`channels-${key}-proxy-updated-dark`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.request.post(`${base}/theme`, { data: "light" });
    await page.getByRole("button", { name, exact: true }).click();
    await page
      .getByRole("button", { name: "Channel actions", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "Remove channel", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Remove channel", exact: true })
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  assert.deepEqual(errors, []);
  console.log(
    "Channels UI passed: catalogue, explicit list/detail editing, saved edits and preserved credentials, masked proxy URLs with unchanged-save/replacement/explicit-auth precedence, menu, executor binding, QR setup, theme, locale, narrow layout, Enter/Escape, conversation navigation, recoverable search results and compact empty-account actions.",
  );
} finally {
  controller.abort();
  await runtime.shutdown();
  await browser?.close();
  for (const response of listeners) response.end();
  await new Promise((resolve) => server.close(resolve));
  await rm(storage, { recursive: true, force: true });
}
