import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse, stringify } from "yaml";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { localAuthFixture } from "./local-auth-fixture.mjs";
import {
  workbenchPage,
  prepareAccount,
  nativeServiceCall,
} from "./native-services.mjs";
import { openApiSettings } from "./profile-flows.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";

const artifacts = resolve("artifacts/desktop", `pi-extensions-${Date.now()}`);
const profile = join(artifacts, "profile");
await mkdir(profile, { recursive: true });
console.log(artifacts);
const source = join(artifacts, "native-fixture");
await mkdir(source);
await writeFile(
  join(source, "package.json"),
  JSON.stringify({
    name: "pi-desktop-fixture",
    version: "1.0.0",
    pi: { extensions: ["./extension.mjs"] },
  }),
);
await writeFile(
  join(source, "extension.mjs"),
  `export default function(pi) { pi.registerTool({name:"native_echo",label:"Native echo",description:"Native echo",parameters:{type:"object",properties:{value:{type:"string"}},required:["value"]},async execute(id,input,signal,update,ctx){ const answer=await ctx.ui.input("Native question"); return {content:[{type:"text",text:input.value+":"+answer}]}; }}); }`,
);
const auth = await localAuthFixture();
const requests = [];
const server = createServer(async (request, response) => {
  if (request.url.endsWith("/models"))
    return response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ data: [{ id: "harness-fixture" }] }));
  let body = "";
  for await (const part of request) body += part;
  const input = JSON.parse(body);
  requests.push(input);
  const send = (delta, finish_reason) =>
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (requests.length === 1) {
    expect(
      input.tools.some((tool) => tool.function.name === "native_echo"),
    ).toBe(true);
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "pi_native",
            type: "function",
            function: {
              name: "native_echo",
              arguments: JSON.stringify({ value: "hello" }),
            },
          },
        ],
      },
      "tool_calls",
    );
  } else
    send(
      {
        content:
          requests.length === 2
            ? "Pi harness completed."
            : "Yomni harness completed.",
      },
      "stop",
    );
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const config = parse(await readFile("config/default.yml", "utf8"));
config.profiles.default.plugins["yomni.user-accounts"].config = auth.config;
const configFile = join(artifacts, "default.yml");
await writeFile(configFile, stringify(config));
const plugins = await prepareBundledPlugins();
const bootstrap = join(artifacts, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from "electron";app.setPath("userData",${JSON.stringify(profile)});await import(${JSON.stringify(pathToFileURL(resolve("out/main/index.js")).href)});`,
);
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_TEST_DATA: profile,
  YOMNI_DEFAULT_CONFIG: configFile,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let mainPage;
const errors = [];
const launch = async () => {
  app = await electron.launch({ args: [bootstrap], env });
  app
    .process()
    .stdout?.on(
      "data",
      (chunk) => void appendFile(join(artifacts, "native.log"), chunk),
    );
  app
    .process()
    .stderr?.on(
      "data",
      (chunk) => void appendFile(join(artifacts, "native.log"), chunk),
    );
  const page = await workbenchPage(app);
  mainPage = page;
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
};
async function openPiSettings(page) {
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("yomni.open-settings", {
        detail: { pluginId: "yomni.pi-agent" },
      }),
    ),
  );
  let settings;
  await expect
    .poll(
      async () => {
        for (const candidate of [page, ...app.context().pages()]) {
          if (
            await candidate
              .locator(".pi-install-row")
              .isVisible()
              .catch(() => false)
          ) {
            settings = candidate;
            return true;
          }
        }
        return false;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  return settings;
}
async function backToChat(page) {
  const composer = page.getByRole("textbox", { name: "消息", exact: true });
  for (
    let attempt = 0;
    attempt < 4 && !(await composer.isVisible());
    attempt++
  ) {
    await page
      .getByRole("button", { name: /^(返回|Back)$/, exact: true })
      .first()
      .click();
    await page.waitForTimeout(300);
  }
  await expect(composer).toBeVisible();
}
try {
  let page = await launch();
  await prepareAccount(page, auth.credentials);
  await openApiSettings(page);
  await page.getByRole("button", { name: "添加 AI 服务", exact: true }).click();
  await page.getByRole("button", { name: "高级设置", exact: true }).click();
  await page.getByLabel("配置名称", { exact: true }).fill("Harness fixture");
  await page
    .getByLabel("API 地址", { exact: true })
    .fill(`http://127.0.0.1:${server.address().port}/v1`);
  await page.getByLabel("API 密钥", { exact: true }).fill("fixture-key");
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  await page
    .getByLabel("手动输入模型 ID", { exact: true })
    .fill("harness-fixture");
  await page
    .locator(".service-custom-model")
    .getByRole("button", { name: "添加模型", exact: true })
    .click();
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(/保存成功/);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /^(新对话|New conversation|New chat)$/ })
    .filter({ visible: true })
    .first()
    .click();
  const trigger = page.locator(".model-menu-trigger").last();
  await trigger.click();
  await page.locator(".model-menu-row").filter({ hasText: /^模型/ }).click();
  await page
    .locator(".model-options button")
    .filter({ hasText: "harness-fixture" })
    .click();
  await trigger.click();
  await page.getByRole("button", { name: /^Harness/ }).click();
  await expect(
    page.getByRole("button", { name: "Pi", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pi", exact: true }).click();
  await expect(trigger).toContainText("Pi");
  for (const [mode, width] of [
    ["dark", 1100],
    ["light", 1100],
    ["dark", 640],
  ]) {
    await nativeServiceCall(page, "appearance", "setMode", { mode });
    await resizeNativeWorkbench(app, page, width, 800);
    await trigger.click();
    await page.getByRole("button", { name: /^Harness/ }).click();
    await page.waitForTimeout(500);
    await page.screenshot({
      path: join(artifacts, `${mode}-${width}.png`),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
  }
  let settings = await openPiSettings(page);
  await settings
    .getByRole("textbox", { name: /扩展包来源|Package source/ })
    .fill(source);
  await settings.getByRole("button", { name: /^(安装|Install)$/ }).click();
  await expect(settings.locator(".pi-package-row")).toHaveCount(1, {
    timeout: 30000,
  });
  const toggle = settings.getByRole("switch");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  for (const [mode, width] of [
    ["light", 1100],
    ["dark", 1100],
    ["dark", 640],
  ]) {
    await nativeServiceCall(page, "appearance", "setMode", { mode });
    await resizeNativeWorkbench(app, page, width, 800);
    await settings.waitForTimeout(450);
    await settings.screenshot({
      path: join(artifacts, `extensions-${mode}-${width}.png`),
      animations: "disabled",
    });
    expect(
      await settings
        .locator(".pi-settings")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
  }
  await settings.getByRole("button", { name: /^(移除|Remove)$/ }).click();
  await expect(settings.getByRole("dialog")).toBeVisible();
  await settings.screenshot({
    path: join(artifacts, "remove-dialog.png"),
    animations: "disabled",
  });
  await settings.keyboard.press("Escape");
  await expect(settings.getByRole("dialog")).toHaveCount(0);
  await backToChat(page);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("Run the native echo extension.");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const approval = page.getByRole("region", {
    name: "工具执行确认",
    exact: true,
  });
  await expect(approval).toBeVisible({ timeout: 15000 });
  expect(requests.length).toBe(1);
  await approval.getByRole("button", { name: "允许", exact: true }).click();
  const question = page.getByRole("dialog", { name: "Native question" });
  await expect(question).toBeVisible({ timeout: 15000 });
  await question.getByRole("textbox").fill("answer");
  await page.screenshot({
    path: join(artifacts, "native-input.png"),
    animations: "disabled",
  });
  await question.getByRole("button", { name: /^(确定|OK|Confirm)$/ }).click();
  await expect(
    page.getByText("Pi harness completed.", { exact: true }).last(),
  ).toBeVisible({ timeout: 45000 });
  expect(requests.length).toBe(2);
  const result = requests[1].messages.find((item) => item.role === "tool");
  expect(result.content).toBe("hello:answer");
  await page.screenshot({
    path: join(artifacts, "completed.png"),
    animations: "disabled",
  });
  await expect(
    page.getByRole("button", { name: "模型与思考设置", exact: true }),
  ).toBeEnabled();
  await app.close();
  app = undefined;
  page = await launch();
  await expect(
    page.getByText("Pi harness completed.", { exact: true }).last(),
  ).toBeVisible({ timeout: 30000 });
  settings = await openPiSettings(page);
  await expect(settings.locator(".pi-package-row")).toHaveCount(1);
  await expect(settings.getByRole("switch")).toBeChecked();
  await settings.getByRole("button", { name: /^(移除|Remove)$/ }).click();
  await settings
    .getByRole("dialog")
    .getByRole("button", { name: /^(移除|Remove)$/ })
    .click();
  await expect(settings.locator(".pi-package-row")).toHaveCount(0, {
    timeout: 30000,
  });
  await backToChat(page);
  await expect(page.locator(".model-menu-trigger").last()).toContainText("Pi", {
    timeout: 15000,
  });
  await page.locator(".model-menu-trigger").last().click();
  await page.getByRole("button", { name: /^Harness/ }).click();
  await page.getByRole("button", { name: "Yomni", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".model-menu-trigger").last()).toContainText(
    "Yomni",
  );
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("Continue with Yomni.");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(
    page.getByText("Yomni harness completed.", { exact: true }).last(),
  ).toBeVisible({ timeout: 45000 });
  expect(requests.length).toBe(3);
  expect(
    requests[2].messages.some(
      (item) =>
        item.role === "assistant" && item.content === "Pi harness completed.",
    ),
  ).toBe(true);
  await expect(
    page.getByRole("button", { name: "模型与思考设置", exact: true }),
  ).toBeEnabled();
  expect(await readFile(join(artifacts, "native.log"), "utf8")).not.toContain(
    "[Observation enqueue]",
  );
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .getByRole("region", { name: "界面与语言", exact: true })
    .getByRole("combobox")
    .nth(1)
    .click();
  await page.getByRole("option", { name: "English", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Message", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  settings = await openPiSettings(page);
  await expect(
    settings.getByRole("textbox", { name: "Package source", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "Install", exact: true }),
  ).toBeVisible();
  await expect(
    settings.getByText("No Pi packages installed", { exact: true }),
  ).toBeVisible();
  await settings.waitForTimeout(450);
  await settings.screenshot({
    path: join(artifacts, "extensions-english.png"),
    animations: "disabled",
  });
  expect(errors).toEqual([]);
  await writeFile(
    join(artifacts, "report.json"),
    JSON.stringify(
      {
        artifacts,
        errors,
        restarted: true,
        toolApproval: true,
        nativeExtension: true,
        extensionInput: true,
        packageLifecycle: true,
        harnesses: ["Pi", "Yomni"],
        requests: requests.map((item) => ({
          model: item.model,
          roles: item.messages.map((message) => message.role),
        })),
      },
      null,
      2,
    ),
  );
  console.log(
    "Native Pi packages, approved native tool and dialog, restart persistence, Yomni continuation and theme screenshots passed.",
  );
} catch (error) {
  await writeFile(
    join(artifacts, "request-shapes.json"),
    JSON.stringify(
      requests.map((item) => ({
        model: item.model,
        tools: item.tools?.map((tool) => tool.function.name),
        messages: item.messages,
      })),
      null,
      2,
    ),
  );
  await mainPage
    ?.screenshot({ path: join(artifacts, "failure-workbench.png") })
    .catch(() => {});
  if (mainPage)
    await writeFile(
      join(artifacts, "failure-text.txt"),
      await mainPage.locator("body").innerText(),
    );
  for (const page of app?.windows() ?? []) {
    if (page.url().startsWith("yomni-application:"))
      await page
        .screenshot({ path: join(artifacts, "failure-main.png") })
        .catch(() => {});
  }
  throw error;
} finally {
  await app?.close();
  await auth.close();
  await new Promise((done) => server.close(done));
}
