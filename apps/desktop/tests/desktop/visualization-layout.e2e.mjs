import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import {
  mkdtemp,
  mkdir,
  writeFile,
  appendFile,
  readFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";
const data = await mkdtemp(join(tmpdir(), "yomni-layout-"));
const artifacts = resolve(
  "artifacts/desktop/visualization-layout",
  String(Date.now()),
);
await mkdir(artifacts, { recursive: true });
let stage = 0,
  lastRoot,
  requestError;
const original =
  (process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE ??
  process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE)
    ? await readFile(
        process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE ??
          process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE,
        "utf8",
      )
    : `<div id="wx-beijing-today"><h2>Responsive chart</h2><svg id="wx-chart" style="width:100%;display:block"></svg><p>Responsive layout regression</p></div><script>const root=document.querySelector('#wx-beijing-today'),svg=document.querySelector('svg');function draw() { svg.setAttribute('height',root.clientWidth<500?'300':'200');svg.innerHTML='<rect width="90%" height="100" fill="var(--viz-series-1)"/>'; } draw();new ResizeObserver(draw).observe(root);</script>`;
const fragment =
  `<script>window.layoutDocumentId=Math.random();window.nativeLayoutErrors=[];window.drawCount=0;window.addEventListener('error',event=>{if(event.message.startsWith('ResizeObserver'))window.nativeLayoutErrors.push(event.message)});</script>` +
  original.replace(
    "function draw() {",
    "function draw() { window.drawCount++;",
  );
const server = createServer(async (request, response) => {
  try {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (!request.url?.includes("chat/completions")) {
      response.end(JSON.stringify({ data: [{ id: "layout-test" }] }));
      return;
    }
    const body = JSON.parse(raw);
    let name, input, content;
    if (!body.tools?.length) content = "Responsive chart";
    else {
      const tools = body.messages.filter((message) => message.role === "tool");
      const skill = tools.find((message) =>
        message.content?.includes("Current Yomni artifact directory"),
      );
      lastRoot =
        skill?.content.match(/file:\/\/\/[^\s<>]+(?=\/<title>)/)?.[0] ??
        lastRoot;
      const step = stage++;
      if (step === 0) {
        name = "skill_execute";
        input = { skill: "visualize" };
      } else if (step === 1) {
        assert.ok(lastRoot);
        name = "filesystem_create";
        input = { path: lastRoot + "/weather.html", content: fragment };
      } else if (step === 2) {
        name = "ui_preview";
        input = { path: lastRoot + "/weather.html" };
      } else if (step === 3) {
        const preview = JSON.parse(tools.at(-1).content);
        assert.deepEqual(preview.errors, []);
        name = "ui_publish";
        input = { path: lastRoot + "/weather.html", title: "天气图布局验证" };
      } else {
        const result = tools
          .map((message) => {
            try {
              return JSON.parse(message.content);
            } catch {
              return {};
            }
          })
          .find((value) => value.directive);
        assert.ok(result?.directive);
        content = result.directive;
      }
    }
    const delta = name
      ? {
          tool_calls: [
            {
              index: 0,
              id: "layout-" + stage,
              type: "function",
              function: { name, arguments: JSON.stringify(input) },
            },
          ],
        }
      : { content };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: name ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    requestError = error;
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const launch = async () => {
  const application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  for (const output of [
    application.process().stdout,
    application.process().stderr,
  ])
    output?.on("data", (chunk) => {
      void appendFile(join(artifacts, "host.log"), chunk);
    });
  return application;
};
async function closeApplication(application) {
  const process = application.process();
  let timer;
  try {
    await Promise.race([
      application.close(),
      new Promise((done) => {
        timer = setTimeout(() => {
          process.kill();
          done();
        }, 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
let app,
  approving = true;
async function workspacePage(application) {
  let page = await application.firstWindow();
  if (page.url().endsWith("#account")) {
    await page.getByLabel("用户名", { exact: true }).fill("activity-fixture");
    await page
      .getByLabel("密码", { exact: true })
      .fill("activity-fixture-password");
    const setup = page.getByRole("button", { name: "创建并进入", exact: true });
    if (await setup.isVisible()) {
      await page
        .getByLabel("确认密码", { exact: true })
        .fill("activity-fixture-password");
      await setup.click();
    } else
      await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect
      .poll(
        () =>
          application
            .windows()
            .some(
              (page) =>
                page.url().includes("index.html") &&
                !page.url().endsWith("#account"),
            ),
        { timeout: 60000 },
      )
      .toBe(true);
    page = application
      .windows()
      .find(
        (page) =>
          page.url().includes("index.html") && !page.url().endsWith("#account"),
      );
  }
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .waitFor({ timeout: 60000 });
  return page;
}
try {
  app = await launch();
  let page = await workspacePage(app);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.yomni?.models);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(
      (window) => !window.webContents.isOffscreen(),
    );
    window?.show();
  });
  assert.ok(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(
        (window) => window.isVisible() && !window.webContents.isOffscreen(),
      ),
    ),
    "Acceptance must use a visible production window",
  );
  await enableDefaultAgent(app, page);
  await page.evaluate(
    (baseUrl) =>
      window.yomni.models.saveProfile({
        name: "Layout acceptance",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "layout-test",
        models: ["layout-test"],
        apiKey: "fixture-only",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  const approve = async () => {
    while (approving) {
      try {
        const button = page
          .getByRole("button", { name: /^(允许本次|允许执行|允许)$/ })
          .first();
        if (await button.isVisible()) await button.click({ timeout: 500 });
      } catch {
        /* The approval may settle or the isolated window may close between observations. */
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const approvals = approve();
  const send = async (text) => {
    await page.getByRole("textbox", { name: "消息", exact: true }).fill(text);
    await page.getByRole("button", { name: "发送", exact: true }).click();
  };
  await send("LAYOUT_ACCEPTANCE");
  await expect(page.locator("iframe")).toHaveCount(1, { timeout: 60000 });
  await expect(
    page.getByRole("button", { name: "发送", exact: true }),
  ).toBeVisible({ timeout: 30000 });
  const widget = page.frameLocator("iframe");
  await page.locator("iframe").scrollIntoViewIfNeeded();
  await expect(widget.locator("#wx-chart")).toBeVisible();
  const layout = () =>
    widget.locator("body").evaluate(() => ({
      draws: window.drawCount,
      errors: window.nativeLayoutErrors,
      id: window.layoutDocumentId,
      height: innerHeight,
      overflow: document.documentElement.scrollHeight - innerHeight,
    }));
  await expect
    .poll(async () => (await layout()).overflow)
    .toBeLessThanOrEqual(1);
  await page.waitForTimeout(500);
  const first = await layout();
  await page.waitForTimeout(2000);
  assert.deepEqual(await layout(), first, "Idle native layout must settle");
  assert.deepEqual(first.errors, []);
  assert.ok(first.overflow <= 1, JSON.stringify(first));
  await expect(page.locator(".visualization-error")).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "01-idle-light.png") });
  for (const width of [780, 1100]) {
    await app.evaluate(
      ({ BrowserWindow }, width) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.isVisible())
          ?.setSize(width, 900),
      width,
    );
    await page.waitForTimeout(500);
    const resized = await layout();
    assert.equal(resized.id, first.id);
    assert.deepEqual(resized.errors, []);
    assert.ok(resized.overflow <= 1);
  }
  await page.locator(".visualization-toolbar button").click();
  await expect(page.locator(".visualization-shell")).toHaveJSProperty(
    "open",
    true,
  );
  assert.equal(
    await page
      .locator(".visualization-shell")
      .evaluate((node) => node.matches(":modal")),
    true,
  );
  await page.locator(".visualization-toolbar button").click();
  await page.waitForTimeout(300);
  assert.equal((await layout()).id, first.id);
  await page.evaluate(() => {
    const current = JSON.parse(localStorage.getItem("yomni.theme") || "{}");
    localStorage.setItem(
      "yomni.theme",
      JSON.stringify({ ...current, mode: "dark" }),
    );
  });
  await page.reload();
  await page.locator("iframe").scrollIntoViewIfNeeded();
  await expect(widget.locator("html")).toHaveAttribute("data-theme", "dark", {
    timeout: 30000,
  });
  await expect(widget.locator("#wx-chart")).toBeVisible();
  await page.waitForTimeout(500);
  assert.deepEqual((await layout()).errors, []);
  await page.screenshot({ path: join(artifacts, "02-dark.png") });
  const beforeError = (await layout()).id;
  await widget.locator("body").evaluate(() =>
    setTimeout(() => {
      throw new Error("layout-real-error-private-diagnostic");
    }, 0),
  );
  await expect(page.locator(".visualization-error")).toContainText(
    "可视化运行遇到问题",
  );
  assert.doesNotMatch(
    await page.locator(".visualization-error").innerText(),
    /layout-real-error-private-diagnostic/,
  );
  await page.locator(".visualization-error").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(artifacts, "03-friendly-error.png") });
  await page
    .locator(".visualization-error")
    .getByRole("button", { name: "重试", exact: true })
    .click();
  await expect
    .poll(async () => {
      try {
        return (await layout()).id;
      } catch {
        return beforeError;
      }
    })
    .not.toBe(beforeError);
  await expect(page.locator(".visualization-error")).toHaveCount(0);
  await page.waitForTimeout(500);
  assert.deepEqual((await layout()).errors, []);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.isVisible())
      ?.setSize(780, 900),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(500);
  assert.ok((await layout()).overflow <= 1);
  await page.screenshot({ path: join(artifacts, "04-narrow-recovered.png") });
  assert.equal(requestError, undefined);
  assert.ok(
    errors.every((error) =>
      error.includes("layout-real-error-private-diagnostic"),
    ),
    JSON.stringify(errors),
  );
  await writeFile(
    join(artifacts, "acceptance.json"),
    JSON.stringify(
      {
        visible: true,
        offscreen: false,
        fixture:
          process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE ??
          process.env.YOMNI_VISUALIZATION_LAYOUT_FIXTURE ??
          "responsive fixture",
        idle: first,
        recovered: await layout(),
        unexpectedPageErrors: errors.filter(
          (error) => !error.includes("layout-real-error-private-diagnostic"),
        ),
      },
      null,
      2,
    ),
  );
  approving = false;
  await approvals;
  console.log(
    "Visible production Yomni window passed: original chart, idle layout, native resize notifications, preview, width changes, fullscreen, themes, real error and retry. " +
      artifacts,
  );
} catch (error) {
  console.error("Visible layout acceptance failed", error);
  try {
    const page = app.windows().find((page) => !page.url().endsWith("#account"));
    await page.screenshot({ path: join(artifacts, "failure.png") });
    console.error(await page.locator("body").innerText());
  } catch {
    /* Keep the original failure if the window already closed. */
  }
  throw error;
} finally {
  approving = false;
  if (app) await closeApplication(app);
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
