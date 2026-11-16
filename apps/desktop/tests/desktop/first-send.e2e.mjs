import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const artifacts = resolve("artifacts/desktop", `first-send-${Date.now()}`);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const result = { artifacts, requests: [], rounds: [], errors: [] };
const logs = [];
const reply = "FIRST_SEND_OK";
const sidebarLabel = "切换侧栏";
const welcome = "我们要做些什么？";
const model = createServer(async (request, response) => {
  if (request.method === "GET") {
    response.end(JSON.stringify({ data: [{ id: "fixture" }] }));
    return;
  }
  for await (const _chunk of request) {
    // The clock starts when Yomni has sent the complete request.
  }
  result.requests.push(Date.now());
  response.setHeader("Content-Type", "text/event-stream");
  for (const [delta, finish_reason] of [
    [{ role: "assistant", content: reply }, null],
    [{}, "stop"],
  ]) {
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  }
  response.end("data: [DONE]\n\n");
});
await new Promise((done) => model.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_PLUGINS_DIR;
delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
let app, page;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => result.errors.push(error.message));
  await prepareAccount(page);
  const call = (alias, method, input) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      input,
    );
  const profile = await call("modelOperations", "save", {
    name: "First send fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${model.address().port}/v1`,
    apiKey: "fixture",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  const input = page.locator(".composer textarea");
  for (let index = 0; index < 3; index++) {
    if (index > 0)
      await page.getByText("新对话", { exact: true }).first().click();
    await expect(input).toBeEditable({ timeout: 30000 });
    const sidebar = page
      .getByRole("button", { name: sidebarLabel, exact: true })
      .first();
    if ((await sidebar.getAttribute("aria-pressed")) !== "true")
      await sidebar.click();
    await expect(sidebar).toHaveAttribute("aria-pressed", "true");
    const prompt = `First send regression ${index + 1}`;
    await input.fill(prompt);
    await page.evaluate(
      ({ prompt, welcome, sidebarLabel, reply }) => {
        const timing = (window.firstSendTiming = {});
        const log = () =>
          document.querySelector('[role="log"]')?.textContent ?? "";
        document.addEventListener(
          "keydown",
          () => {
            timing.press = Date.now();
          },
          { capture: true, once: true },
        );
        const observer = new MutationObserver(() => {
          if (!timing.press) return;
          const text = log();
          if (text.includes(prompt)) {
            timing.message ??= Date.now();
            if (text.includes(welcome)) timing.welcomeOverlapsMessage = true;
          }
          const sidebar = document.querySelector(
            `button[aria-label="${sidebarLabel}"]`,
          );
          if (sidebar?.getAttribute("aria-pressed") === "false")
            timing.sidebarClosed = true;
          if (text.includes(reply)) {
            timing.reply = Date.now();
            observer.disconnect();
          }
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["aria-pressed"],
        });
      },
      { prompt, welcome, sidebarLabel, reply },
    );
    await input.press("Enter");
    await expect(page.getByRole("log")).toContainText(reply, {
      timeout: 30000,
    });
    await expect(
      page.getByRole("button", { name: "发送", exact: true }),
    ).toBeVisible();
    const timing = await page.evaluate(() => window.firstSendTiming);
    result.rounds.push(timing);
    expect(timing.message).toBeGreaterThanOrEqual(timing.press);
    expect(timing.welcomeOverlapsMessage).toBeUndefined();
    expect(timing.sidebarClosed).toBeUndefined();
    await expect(sidebar).toHaveAttribute("aria-pressed", "true");
  }
  expect(result.requests).toHaveLength(3);
  expect(result.errors).toEqual([]);
  await page.screenshot({ path: join(artifacts, "conversation.png") });
  result.passed = true;
} catch (error) {
  result.failure = error.stack;
  process.exitCode = 1;
} finally {
  model.closeAllConnections();
  await new Promise((done) => model.close(done));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  await writeFile(join(artifacts, "host.log"), logs.join(""));
  console.log(JSON.stringify(result));
  if (app && app.process().exitCode === null && page && !page.isClosed()) {
    const closed = app.waitForEvent("close", { timeout: 20000 });
    void nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "application",
      "quit",
    ).catch(() => {});
    await closed;
  } else if (app && app.process().exitCode === null) await app.close();
}
