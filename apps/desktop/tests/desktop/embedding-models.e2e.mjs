import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-embedding-models-"));
const artifacts = resolve("artifacts/desktop/embedding-models");
await mkdir(artifacts, { recursive: true });
if (process.env.YOMNI_LOCAL_EMBED_CACHE ?? process.env.PAL_LOCAL_EMBED_CACHE)
  await cp(
    process.env.YOMNI_LOCAL_EMBED_CACHE ?? process.env.PAL_LOCAL_EMBED_CACHE,
    join(data, "data/models/embeddings/models"),
    { recursive: true },
  );
const calls = [];
const server = createServer((request, response) => {
  calls.push(request.url);
  response.setHeader("content-type", "application/json");
  response.end(
    JSON.stringify(
      request.url.endsWith("/models")
        ? { data: [{ id: "text-embedding-test" }, { id: "chat-test" }] }
        : { data: [{ index: 0, embedding: [0.1, 0.2] }] },
    ),
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
async function capture(page, name) {
  await page.waitForTimeout(450);
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
  await page.screenshot({ path: join(artifacts, name) });
}
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const account = await accountPage(app);
  const page = await setupAdministrator(app, account, {
    username: "owner",
    password: "owner-password-123",
  });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("tab", { name: "向量模型", exact: true }).click();
  await expect(
    page.getByRole("tab", { name: "向量模型", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".api-profile-list .mu-manage-item")).toHaveCount(
    1,
  );
  await expect(page.getByText("ONNX（本地）", { exact: true })).toBeVisible();
  await expect(
    page.locator(".api-profile-list").getByRole("switch"),
  ).toHaveCount(0);
  await expect(
    page.locator(".embedding-local-row, .embedding-remote-row"),
  ).toHaveCount(0);
  await capture(page, "embedding-services-light.png");

  await page.getByRole("button", { name: "添加向量服务", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "添加向量服务" });
  await expect(
    dialog.getByRole("button", { name: "获取模型", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "服务", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "DeepSeek", exact: true }),
  ).toHaveCount(0);
  await capture(page, "embedding-provider-menu-light.png");
  await page.getByRole("option", { name: "ONNX（本地）", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "配置 ONNX" });
  await expect(dialog.getByLabel("API 密钥", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("API 地址", { exact: true })).toHaveCount(0);
  const catalog = await page.evaluate(() =>
    window.pal.models.localEmbeddings(),
  );
  expect(catalog.length).toBeGreaterThan(3);
  await expect(dialog.locator(".mu-model-card")).toHaveCount(catalog.length);
  await dialog
    .getByLabel("搜索模型名称或 ID", { exact: true })
    .fill("bge-small-zh-v1.5");
  await expect(dialog.locator(".mu-model-card")).toHaveCount(1);
  const localModel = dialog.locator('[data-model-id="BAAI/bge-small-zh-v1.5"]');
  if (
    process.env.YOMNI_LOCAL_EMBED_CACHE ??
    process.env.PAL_LOCAL_EMBED_CACHE
  ) {
    await localModel
      .getByRole("button", { name: "下载 BAAI/bge-small-zh-v1.5", exact: true })
      .click();
    await expect(localModel.getByRole("switch")).toBeChecked({
      timeout: 180_000,
    });
    await localModel.getByRole("switch").click();
    await expect(localModel.getByRole("switch")).not.toBeChecked();
    await localModel.getByRole("switch").click();
    await expect(localModel.getByRole("switch")).toBeChecked();
  } else {
    await expect(localModel.getByRole("switch")).toBeDisabled();
    await expect(
      localModel.getByRole("button", {
        name: "下载 BAAI/bge-small-zh-v1.5",
        exact: true,
      }),
    ).toBeEnabled();
  }
  await dialog.getByLabel("搜索模型名称或 ID", { exact: true }).fill("");
  // Input focus can scroll the modal body while the filtered catalog expands.
  await dialog.locator(".mu-dialog-body").evaluate((body) => {
    body.scrollTop = 0;
  });
  const onnxService = dialog.getByRole("combobox", {
    name: "服务",
    exact: true,
  });
  await expect(onnxService).toBeInViewport();
  await capture(page, "onnx-catalog-light.png");
  await dialog.getByRole("button", { name: "完成", exact: true }).click();

  await page.getByRole("button", { name: "添加向量服务", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "添加向量服务" });
  await dialog.getByRole("combobox", { name: "服务", exact: true }).click();
  await page.getByRole("option", { name: "自定义服务", exact: true }).click();
  await dialog.getByLabel("配置名称", { exact: true }).fill("Vector service");
  await dialog.getByLabel("API 地址", { exact: true }).fill(baseUrl);
  await dialog.getByLabel("API 密钥", { exact: true }).fill("test-key");
  // Cover the old 900 ms API-key auto-discovery debounce.
  await page.waitForTimeout(1200);
  expect(calls.some((url) => url.endsWith("/models"))).toBe(false);
  await dialog.getByRole("button", { name: "添加模型", exact: true }).click();
  await dialog
    .getByLabel("手动输入模型 ID", { exact: true })
    .fill("text-embedding-test");
  await dialog
    .locator(".service-custom-model")
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  const remoteModel = dialog.locator('[data-model-id="text-embedding-test"]');
  await expect(remoteModel).toHaveClass(/mu-model-card/);
  await expect(remoteModel.getByRole("switch")).toBeChecked();
  await remoteModel
    .getByRole("button", { name: "测试此模型", exact: true })
    .click();
  await expect(dialog.getByRole("status")).toContainText("调用成功");
  expect(calls).toContain("/v1/embeddings");
  expect(calls.some((url) => url.endsWith("/models"))).toBe(false);
  await dialog.getByRole("button", { name: "添加模型", exact: true }).click();
  await dialog
    .getByLabel("手动输入模型 ID", { exact: true })
    .fill("vector-disabled");
  await dialog
    .locator(".service-custom-model")
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  const disabledModel = dialog.locator('[data-model-id="vector-disabled"]');
  await disabledModel.getByRole("switch").click();
  await expect(disabledModel.getByRole("switch")).not.toBeChecked();
  await page.evaluate(async (url) => {
    await window.pal.models.saveProfile({
      name: "Chat service",
      protocol: "openai-chat",
      baseUrl: url,
      models: ["chat-test"],
      defaultModel: "chat-test",
    });
  }, baseUrl);
  await capture(page, "embedding-dialog-light.png");
  await dialog
    .getByRole("button", { name: "保存向量服务", exact: true })
    .click();
  const vectorRow = page
    .locator(".api-profile-list .mu-manage-item")
    .filter({ hasText: "Vector service" });
  await expect(vectorRow).toBeVisible();
  await expect(page.locator(".api-profile-list .mu-manage-item")).toHaveCount(
    2,
  );
  await expect(page.getByText("Chat service", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "模型", exact: true }).click();
  await expect(page.getByText("Chat service", { exact: true })).toBeVisible();
  await expect(page.getByText("Vector service", { exact: true })).toHaveCount(
    0,
  );

  await page.getByRole("button", { name: "主题设置", exact: true }).click();
  await page.getByRole("combobox", { name: "显示模式", exact: true }).click();
  await page.getByRole("option", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  await page.getByRole("tab", { name: "向量模型", exact: true }).click();
  await capture(page, "embedding-services-dark.png");
  await page
    .getByRole("button", { name: "编辑 Vector service", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("button", { name: "获取模型", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog").locator('[data-model-id="vector-disabled"]'),
  ).toBeVisible();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("switch", { name: "vector-disabled", exact: true }),
  ).not.toBeChecked();
  await capture(page, "embedding-dialog-dark.png");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "编辑 ONNX（本地）", exact: true })
    .click();
  await page.setViewportSize({ width: 760, height: 780 });
  await expect(page.getByRole("dialog", { name: "配置 ONNX" })).toBeVisible();
  await capture(page, "onnx-catalog-dark-narrow.png");
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "服务", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: "ONNX（本地）", exact: true }),
  ).toBeVisible();
  await capture(page, "embedding-provider-menu-dark-narrow.png");
  await page.keyboard.press("Escape");
  console.log("Embedding model configuration desktop checks passed.");
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
