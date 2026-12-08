import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { parse, stringify } from "yaml";
import {
  nativeContributionCall,
  nativeServiceCall,
  workbenchPage,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const host = resolve(import.meta.dirname, "../..");
const artifactsRoot = resolve(
  process.env.YOMNI_E2E_ARTIFACTS ?? join(host, "artifacts/desktop"),
);
await mkdir(artifactsRoot, { recursive: true });
const artifacts = await mkdtemp(join(artifactsRoot, "image-viewer-"));
console.log(artifacts);
const workspace = join(artifacts, "workspace");
const profile = join(artifacts, "profile");
await mkdir(workspace);
await mkdir(profile);
const configPath = join(artifacts, "config.yml");
const config = parse(await readFile(join(host, "config/default.yml"), "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].enabled = false;
await writeFile(configPath, stringify(config));
await writeFile(
  join(workspace, "review.md"),
  "# Review checklist\n\n- Verify image preview at the original size.\n- Verify keyboard dismissal.\n",
);

let page;
const app = await electron.launch({
  args: [join(host, "tests/desktop/bootstrap.mjs")],
  cwd: host,
  env: {
    ...process.env,
    YOMNI_TEST_DATA: profile,
    YOMNI_DATA_DIR: profile,
    YOMNI_DEFAULT_CONFIG: configPath,
    YOMNI_PLUGINS_DIR: resolve(
      process.env.YOMNI_E2E_PLUGINS ?? join(host, "artifacts/product-plugins"),
    ),
    YOMNI_TRUSTED_CORE_PLUGINS_DIR: resolve(
      process.env.YOMNI_E2E_PLUGINS ?? join(host, "artifacts/product-plugins"),
    ),
    ELECTRON_RENDERER_URL: "",
  },
});
try {
  page = await workbenchPage(app);
  page.setDefaultTimeout(12000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const call = (alias, method, input = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const write = (method, ...args) => call("workflowWrite", method, { args });
  const appearance = (mode) =>
    nativeServiceCall(page, "appearance", "setMode", { mode });
  const attach = page.getByRole("textbox", { name: /^(Message|消息)$/ });
  await expect(attach).toBeEditable({ timeout: 45000 });
  await appearance("light");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await resizeNativeWorkbench(app, page, 1250, 800);
  const example = await page.screenshot({ animations: "disabled" });
  const imageName = "workspace-preview.png";
  await writeFile(join(workspace, imageName), example);
  await call("projectOperations", "importDirectory", {
    path: workspace,
    displayName: "Image preview review",
  });
  const project = (await call("projects", "list")).items.find(
    ({ path }) => path === workspace,
  );
  assert.ok(project);
  const conversation = await write("create", project.id);
  const append = (role, content) =>
    write(
      "appendMessage",
      conversation.id,
      {
        id: crypto.randomUUID(),
        role,
        content,
        createdAt: new Date().toISOString(),
      },
      project.id,
    );
  await append("user", "Please show the screenshot and the review checklist.");
  await append(
    "assistant",
    [
      "The workspace screenshot and the review checklist are ready.",
      `![Workspace screenshot](./${imageName})`,
      `[View screenshot](./${imageName}) · [Review checklist](./review.md)`,
    ].join("\n\n"),
  );
  await write("update", conversation.id, { title: "Image preview review" });
  await page
    .locator(`.app-sidebar [data-sidebar-session="${conversation.id}"]:visible`)
    .last()
    .click();

  const preview = page.locator(".yomni-image-viewer[open]");
  const image = preview.locator("img");
  const fit = preview.getByRole("button", {
    name: /^(Fit to window|适应窗口)$/,
  });
  const close = preview.getByRole("button", {
    name: /^(Close image preview|关闭图片预览)$/,
  });
  const screenshot = (name) =>
    page.screenshot({
      path: join(artifacts, `${name}.png`),
      animations: "disabled",
    });
  const inline = page.getByRole("button", {
    name: "Workspace screenshot",
    exact: true,
  });
  const checkImage = async () => {
    await expect(preview).toBeVisible();
    await expect(image).toBeVisible();
    await expect(fit).toBeEnabled();
    await expect(
      page.getByText(/对话请求打开文件|Conversation requests: Open files/),
    ).toHaveCount(0);
    await page.evaluate(
      () =>
        new Promise((settle) =>
          requestAnimationFrame(() => requestAnimationFrame(settle)),
        ),
    );
  };
  await inline.focus();
  await inline.press("Enter");
  await checkImage();
  await expect(close).toBeFocused();
  const fitWidth = (await image.boundingBox()).width;
  await screenshot("preview-light");
  await preview.getByRole("button", { name: /^(Zoom in|放大)$/ }).click();
  await expect
    .poll(async () => (await image.boundingBox()).width)
    .toBeGreaterThan(fitWidth);
  await fit.click();
  await expect
    .poll(async () => Math.round((await image.boundingBox()).width))
    .toBe(Math.round(fitWidth));
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(inline).toBeFocused();

  await appearance("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await resizeNativeWorkbench(app, page, 870, 690);
  const imageLink = page.getByRole("link", { name: "View screenshot" });
  await imageLink.click();
  await checkImage();
  const fitted = await image.boundingBox();
  assert.ok(fitted.x >= 0 && fitted.x + fitted.width <= 870);
  assert.ok(fitted.y >= 0 && fitted.y + fitted.height <= 690);
  await screenshot("preview-dark-narrow");
  await image.click();
  await expect(preview).toBeVisible();
  await page.mouse.click(4, 100);
  await expect(preview).toHaveCount(0);

  const activeComposer = page
    .locator(".workbench-chat .composer textarea:visible")
    .first();
  await activeComposer.evaluate((element, encoded) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(encoded), (value) =>
      value.charCodeAt(0),
    );
    data.items.add(
      new File([bytes], "attached-preview.png", { type: "image/png" }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  }, example.toString("base64"));
  const attachment = page.locator(".attachment-image-open:visible").first();
  await attachment.click();
  await checkImage();
  const download = preview.getByRole("link", {
    name: /^(Download image|下载图片)$/,
  });
  await expect(download).toHaveAttribute("download", "attached-preview.png");
  const downloaded = join(artifacts, "attachment-download.png");
  await app.evaluate(({ BrowserWindow }, savePath) => {
    const window = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().startsWith("yomni-application:"),
    );
    window.webContents.session.once("will-download", (_event, item) =>
      item.setSavePath(savePath),
    );
  }, downloaded);
  await download.click();
  await expect
    .poll(async () =>
      (await readFile(downloaded).catch(() => Buffer.alloc(0))).equals(example),
    )
    .toBe(true);
  await close.click();
  await expect(preview).toHaveCount(0);

  await page.getByRole("link", { name: "Review checklist" }).click();
  await expect(
    page.getByRole("heading", { name: "Review checklist", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/对话请求打开文件|Conversation requests: Open files/),
  ).toHaveCount(0);
  await screenshot("file-open-directly");
  await page
    .locator(".panel-layout-controls:visible")
    .getByRole("button", {
      name: /^(Toggle sidebar panel|切换侧栏)$/,
      pressed: true,
    })
    .click();
  await imageLink.click();
  await checkImage();
  await preview.getByRole("button", { name: /^(Open file|打开文件)$/ }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator(".file-image-preview img:visible")).toBeVisible();
  await expect(
    page.getByText(/对话请求打开文件|Conversation requests: Open files/),
  ).toHaveCount(0);
  assert.deepEqual(pageErrors, []);
  console.log(
    "PASS: inline, linked and attached image previews; keyboard, zoom, original download and direct file opening",
  );
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "failure.png") })
    .catch(() => {});
  throw error;
} finally {
  await app.close();
}
