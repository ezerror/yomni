import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import assert from "node:assert/strict";
const data = await mkdtemp(join(tmpdir(), "df-browser-tools-"));
const artifacts = resolve("artifacts/desktop/browser-tools");
await mkdir(artifacts, { recursive: true });
const fixture = createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(
    `<html><title>Browser fixture</title><body><h1>Browser tools fixture</h1><input id="name" placeholder="Name"><button id="go" onclick="document.querySelector('#result').textContent=document.querySelector('#name').value">Apply</button><p id="result">Waiting</p><select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select><input id="upload" type="file"><script>console.log('fixture console');</script></body></html>`,
  );
});
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${fixture.address().port}/`;
let uploadPath,
  plan = [],
  round = 0;
const results = new Map();
let imageReceived = false;
const model = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body);
  for (const message of input.messages) {
    if (message.role === "tool")
      results.set(
        Number(message.tool_call_id.split("-").at(-1)),
        JSON.parse(message.content),
      );
    if (
      Array.isArray(message.content) &&
      message.content.some((block) => block.type === "image_url")
    )
      imageReceived = true;
  }
  const batch = plan.slice(round * 2, round * 2 + 2);
  round++;
  const delta = batch.length
    ? {
        tool_calls: batch.map((item, index) => ({
          index,
          id: `call-${(round - 1) * 2 + index}`,
          type: "function",
          function: {
            name: `browser_${item[0]}`,
            arguments: JSON.stringify(
              typeof item[1] === "function" ? item[1]() : item[1],
            ),
          },
        })),
      }
    : { content: "浏览器验证完成" };
  res.setHeader("content-type", "text/event-stream");
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      MODERA_TEST_DATA: data,
      ELECTRON_RENDERER_URL: "",
    },
  });
  const page = await app.firstWindow();
  const root = await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
      apiKey: "fixture",
    });
    for (const id of ["modera.browser", "modera.websearch"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }
    return (await window.modera.projects.list()).items[0].path;
  }, `http://127.0.0.1:${model.address().port}/v1`);
  uploadPath = join(root, "upload-fixture.txt");
  await writeFile(uploadPath, "fixture");
  await page.reload();
  // Exercise both injected TSX settings pages and the backend scan action.
  await page.getByRole("button", { name: "设置", exact: true }).click();
  for (const title of ["浏览器设置", "代理和搜索引擎"]) {
    await page
      .locator(".settings-nav")
      .getByRole("button", { name: title, exact: true })
      .click();
    const inspect = () =>
      app.evaluate(async ({ webContents }) => {
        for (const wc of webContents
          .getAllWebContents()
          .filter((wc) => wc.getURL().includes("settings.html"))) {
          try {
            return await wc.executeJavaScript(
              `(async()=>{const s=await window.moderaPlugin.snapshot();return {text:document.body.innerText,busy:[...document.querySelectorAll("button")].some(b=>b.disabled),slot:s.slot,enabled:s.view.data.enabled}})()`,
            );
          } catch {}
        }
        return null;
      });
    await expect
      .poll(async () => (await inspect())?.text)
      .toContain(title === "浏览器设置" ? "扫描本机浏览器" : "检测可用浏览器");
    await expect.poll(async () => (await inspect())?.busy).toBe(false);
    const png = await app.evaluate(async ({ webContents }) => {
      const wc = webContents
        .getAllWebContents()
        .find((wc) => wc.getURL().includes("settings.html"));
      return (await wc.capturePage()).toPNG().toString("base64");
    });
    await writeFile(
      join(
        artifacts,
        title === "浏览器设置" ? "browser-settings.png" : "search-settings.png",
      ),
      Buffer.from(png, "base64"),
    );
  }
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  plan = [
    ["create", { url }],
    ["devtools", { action: "snapshot" }],
    ["type", { selector: "#name", text: "typed value", clear: true }],
    ["click", { selector: "#go" }],
    ["wait", { text: "typed value" }],
    ["hover", { selector: "#go" }],
    ["select_option", { selector: "#choice", values: ["b"] }],
    ["press_key", { key: "Tab" }],
    [
      "evaluate",
      {
        expression:
          "({value:document.querySelector('#name').value, selected:document.querySelector('#choice').value,result:document.querySelector('#result').textContent})",
      },
    ],
    ["screenshot", {}],
    ["devtools", { action: "ax" }],
    ["devtools", { action: "console" }],
    ["upload_file", { selector: "#upload", files: [uploadPath] }],
    ["get_tab_content", {}],
    ["navigate", { url: `${url}next` }],
    ["back", {}],
    ["forward", {}],
    ["create", { url }],
    ["list", {}],
    ["focus", () => ({ instanceId: results.get(0).instanceId })],
    ["evaluate", { expression: "location.href" }],
    ["close", {}],
    ["list", {}],
  ];
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("验证浏览器工具");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  for (let index = 0; index < plan.length; index++) {
    await page
      .getByRole("button", { name: "允许本次", exact: true })
      .click({ timeout: 40000 });
  }
  await page
    .getByText("浏览器验证完成", { exact: true })
    .waitFor({ timeout: 40000 });
  for (const [index, result] of results)
    assert.ok(
      !result?.error,
      `${index} ${plan[index][0]}: ${JSON.stringify(result)}`,
    );
  assert.equal(results.size, plan.length);
  assert.equal(results.get(8).value, "typed value");
  assert.equal(results.get(8).selected, "b");
  assert.equal(results.get(8).result, "typed value");
  assert.equal(results.get(12).uploaded, 1);
  assert.equal(results.get(15).url, url);
  assert.equal(results.get(16).url, `${url}next`);
  assert.equal(results.get(19).active, true);
  assert.equal(results.get(18).length, 2);
  assert.equal(results.get(22).length, 1);
  assert.equal(imageReceived, true);
  await page.screenshot({ path: join(artifacts, "completed.png") });
  console.log(
    "PASS: two TSX settings pages, 18 browser tools, native input, upload, screenshot image and tab persistence",
  );
} catch (error) {
  console.log(
    await app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .map((wc) => ({ id: wc.id, url: wc.getURL() })),
    ),
  );
  const page = await app.firstWindow();
  console.log((await page.locator("body").innerText()).slice(-5000));
  await page.screenshot({ path: join(artifacts, "failure.png") });
  throw error;
} finally {
  await app?.close();
  model.closeAllConnections();
  fixture.closeAllConnections();
  await Promise.all([
    new Promise((resolve) => model.close(resolve)),
    new Promise((resolve) => fixture.close(resolve)),
  ]);
}
