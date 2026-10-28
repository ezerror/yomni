import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";

const data = await mkdtemp(join(tmpdir(), "pal-embedding-models-"));
if (process.env.PAL_LOCAL_EMBED_CACHE)
  await cp(
    process.env.PAL_LOCAL_EMBED_CACHE,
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
        ? { data: [{ id: "text-embedding-test" }] }
        : { data: [{ index: 0, embedding: [0.1, 0.2] }] },
    ),
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, PAL_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const account = await accountPage(app);
  const page = await setupAdministrator(app, account, {
    username: "owner",
    password: "owner-password-123",
  });
  await page.evaluate(async (url) => {
    await window.pal.models.saveProfile({
      purpose: "embedding",
      name: "Vector service",
      protocol: "openai-chat",
      baseUrl: url,
      models: ["text-embedding-test"],
      defaultModel: "text-embedding-test",
    });
    await window.pal.models.saveProfile({
      name: "Chat service",
      protocol: "openai-chat",
      baseUrl: url,
      models: ["chat-test"],
      defaultModel: "chat-test",
    });
  }, baseUrl);
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: /设置/ }).click();
  await page
    .locator(".settings-nav")
    .getByRole("button", { name: "模型", exact: true })
    .click();
  // A normal settings save refreshes the renderer's model-profile snapshot.
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByText("Chat service", { exact: true })).toBeVisible();
  await expect(page.getByText("Vector service", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("tab", { name: "向量模型", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Vector service/ }),
  ).toBeVisible();
  await expect(page.getByText("Chat service", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "可用向量模型" }),
  ).toContainText("text-embedding-test");
  if (process.env.PAL_LOCAL_EMBED_CACHE) {
    const local = page.getByRole("region", { name: "本地向量模型" });
    const row = local
      .locator(".embedding-local-row")
      .filter({ hasText: "BGE Small 中文" });
    await row.getByRole("button", { name: "下载并启用" }).click();
    await expect(row.getByRole("button", { name: "停用" })).toBeVisible({
      timeout: 120_000,
    });
    await expect(
      page.getByRole("region", { name: "可用向量模型" }),
    ).toContainText("BGE Small 中文");
    await row.getByRole("button", { name: "停用" }).click();
    await expect(row.getByRole("button", { name: "启用" })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "可用向量模型" }),
    ).not.toContainText("BGE Small 中文");
    await row.getByRole("button", { name: "启用" }).click();
    await expect(row.getByRole("button", { name: "停用" })).toBeVisible();
  }
  await page
    .getByRole("button", { name: /^Vector service/ })
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page.getByRole("button", { name: "测试此模型", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("调用成功");
  expect(calls).toContain("/v1/embeddings");
  console.log("Embedding category desktop checks passed.");
} finally {
  await app?.close();
  await new Promise((resolve) => server.close(resolve));
}
