import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile, mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { build } from "esbuild";
import { chromium, expect } from "@playwright/test";
const root = resolve(import.meta.dirname, "..");
const storage = await mkdtemp(join(tmpdir(), "pal-channels-ui-"));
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
  page.on("pageerror", (error) => errors.push(error.message));
  const base = `http://127.0.0.1:${server.address().port}`;
  await mkdir(join(root, "artifacts"), { recursive: true });
  const capture = async (name) => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll(".mu-dialog,.mu-popover-morph")]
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
    await page.screenshot({
      path: join(root, `artifacts/${name}.png`),
      animations: "disabled",
    });
  };
  await page.goto(base);
  await expect(
    page.getByRole("heading", { name: "Channels", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Team assistant", { exact: true })).toBeVisible();
  await capture("channels-list-light");
  assert.ok(
    !(await page.content()).includes("this-token-must-never-reach-the-page"),
  );
  await page.getByRole("tab", { name: /All channels/ }).click();
  await expect(page.locator(".mu-catalog-card")).toHaveCount(10);
  await capture("channels-catalog-light");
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
    page.getByRole("menuitem", { name: "Edit channel" }),
  ).toBeVisible();
  await capture("channels-menu-light");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Channel actions" }).click();
  await page.getByRole("menuitem", { name: "Edit channel" }).click();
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
  await page.request.post(`${base}/theme`, { data: "dark" });
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await expect(
    page.getByRole("heading", { name: "通道", exact: true }),
  ).toBeVisible();
  await capture("channels-list-dark-zh");
  await page.setViewportSize({ width: 560, height: 760 });
  await capture("channels-list-narrow-dark");
  await page.getByRole("button", { name: "添加通道", exact: true }).click();
  await capture("channels-editor-narrow-dark");
  await page.getByRole("combobox", { name: "通道", exact: true }).click();
  await capture("channels-select-narrow-dark");
  await page.getByRole("option", { name: "MQTT", exact: true }).click();
  await capture("channels-mqtt-narrow-dark");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
  console.log(
    "Channels UI passed: catalogue, detail, menu, credentials, executor binding, QR setup, theme, locale, narrow layout, Enter/Escape and conversation navigation.",
  );
} finally {
  controller.abort();
  await runtime.shutdown();
  await browser?.close();
  for (const response of listeners) response.end();
  await new Promise((resolve) => server.close(resolve));
  await rm(storage, { recursive: true, force: true });
}
