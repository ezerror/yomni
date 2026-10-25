import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, cp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { setupAdministrator, accountPage } from "./account-pages.mjs";

// A plugin path is explicit: this acceptance suite never modifies the user's installation.
const plugin = process.env.PAL_EXECUTOR_PLUGIN;
if (!plugin)
  throw new Error(
    "Set PAL_EXECUTOR_PLUGIN to the independently built agent plugin",
  );
const data = await mkdtemp(join(tmpdir(), "pal-executors-"));
const artifacts = resolve("artifacts/desktop", `executors-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const root = join(data, "fixture-plugins");
await mkdir(root);
await cp(
  resolve("artifacts/product-plugins/default-agent"),
  join(root, "default-agent"),
  { recursive: true },
);
const target = join(root, "agents");
await mkdir(target);
for (const name of ["package.json", "pal-manifest.json", "dist"])
  await cp(join(plugin, name), join(target, name), { recursive: true });
const requests = [];
const server = createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  if (request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
    return;
  }
  const body = JSON.parse(raw);
  requests.push(body);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason = null) =>
    response.write(
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  // Exercise the real host tool path through the selected team's lead and child.
  const messages = body.messages ?? [];
  const child = messages.some(
    (message) =>
      typeof message.content === "string" &&
      message.content.includes("delegated worker"),
  );
  const toolReplies = messages.filter((message) => message.role === "tool");
  if (child) send({ content: "子任务已完成：已核查测试资料。" }, "stop");
  else if (!toolReplies.length)
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "roles-call",
            type: "function",
            function: { name: "agent_roles", arguments: "{}" },
          },
        ],
      },
      "tool_calls",
    );
  else if (toolReplies.length === 1)
    send(
      {
        tool_calls: [
          {
            index: 0,
            id: "spawn-call",
            type: "function",
            function: {
              name: "agent_spawn",
              arguments: JSON.stringify({
                roleId: "reviewer",
                task: "只读检查测试资料",
                mode: "foreground",
              }),
            },
          },
        ],
      },
      "tool_calls",
    );
  else send({ content: "团队协作已完成。" }, "stop");
  response.end("data: [DONE]\n\n");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let application;
let page;
try {
  application = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      PAL_TEST_DATA: data,
      PAL_PLUGINS_DIR: root,
      ELECTRON_RENDERER_URL: "",
    },
  });
  page = await setupAdministrator(application, await accountPage(application), {
    username: "executor-test",
    password: "isolated-fixture-password",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForFunction(() => !!window.pal?.executors);
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeVisible({ timeout: 60000 });
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  for (const id of ["pal.default-agent", "pal.agents"]) {
    const result = await page.evaluate(async (id) => {
      const ticket = await window.pal.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) return ticket;
      return window.pal.plugins.setEnabled(id, null, true, ticket.value.token);
    }, id);
    assert.equal(
      result.ok,
      true,
      `${id}: ${JSON.stringify(result)}; catalog: ${JSON.stringify(await page.evaluate(() => window.pal.plugins.list("default").then((value) => ({ errors: value.errors, plugins: value.plugins.map((item) => ({ id: item.manifest.id, state: item.state, error: item.error })) }))))}`,
    );
  }
  const catalog = await page.evaluate(() =>
    window.pal.executors.list("default"),
  );
  assert.equal(catalog.ok, true, JSON.stringify(catalog));
  assert.equal(catalog.value.items.length, 6, JSON.stringify(catalog));
  const chooser = page.getByRole("button", {
    name: "选择智能体或团队",
    exact: true,
  });
  await expect(chooser).toBeEnabled();
  await chooser.focus();
  await chooser.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: /^PAL/ }).first(),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chooser).toBeFocused();
  await chooser.click();
  await expect(page.getByText("研发团队", { exact: true })).toBeVisible();
  await expect(page.locator(".mu-inline-choice-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "welcome-light.png") });
  await page.getByText("研发团队", { exact: true }).click();
  await expect(chooser).toHaveText(/研发团队/);
  await page.getByRole("button", { name: /^管理智能体与团队/ }).click();
  await expect(
    page.getByRole("textbox", { name: "名称", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("textbox", { name: "名称", exact: true })
    .fill("我的审查员");
  await page.getByRole("textbox", { name: "名称", exact: true }).press("Enter");
  await expect(
    page.getByText("已保存，将在新会话中生效", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(artifacts, "manager-light.png") });
  await page.getByRole("button", { name: "账户菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "外观", exact: true }).hover();
  await page.getByRole("menuitem", { name: "明暗模式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "深色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: join(artifacts, "manager-dark.png") });
  await chooser.click();
  await expect(page.getByRole("menuitem", { name: /研发团队/ })).toBeVisible();
  await expect(page.locator(".mu-inline-choice-popover")).toHaveCSS(
    "clip-path",
    "none",
  );
  await page.screenshot({ path: join(artifacts, "welcome-dark.png") });
  await page.keyboard.press("Escape");

  const profile = await page.evaluate(
    (baseUrl) =>
      window.pal.models.saveProfile({
        name: "Fixture",
        protocol: "openai-chat",
        baseUrl,
        defaultModel: "fixture-model",
        models: ["fixture-model"],
        apiKey: "test-key",
      }),
    `http://127.0.0.1:${server.address().port}/v1`,
  );
  await page.reload();
  await expect(
    page.getByRole("button", { name: "选择智能体或团队", exact: true }),
  ).toHaveText(/研发团队/);
  await page
    .getByRole("textbox", { name: "消息", exact: true })
    .fill("请团队完成测试");
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.pal.conversations.list("default")))
          .value.length,
    )
    .toBeGreaterThan(0);
  const conversation = (
    await page.evaluate(() => window.pal.conversations.list("default"))
  ).value[0].id;
  await expect
    .poll(
      async () => {
        await page.evaluate(async () => {
          for (const approval of await window.pal.approvals.list())
            await window.pal.approvals.resolve(approval.id, true);
        });
        const value = await page.evaluate(
          (id) => window.pal.conversations.get(id),
          conversation,
        );
        return value.value?.run?.status;
      },
      { timeout: 60000 },
    )
    .toBe("completed");
  const snapshot = await page.evaluate(
    (id) => window.pal.conversations.get(id),
    conversation,
  );
  assert.equal(snapshot.value.executionBinding.name, "研发团队");
  assert.ok(
    requests.some(
      (request) =>
        JSON.stringify(request.messages).includes("Saved instructions") ||
        JSON.stringify(request.messages).includes("delegated worker"),
    ),
    "A real child model request must occur",
  );
  assert.ok(
    requests.some((request) =>
      JSON.stringify(request.messages).includes("delegate-report"),
    ) || snapshot.value.messages.some((message) => message.delegationReport),
    "The host must deliver the child report",
  );
  assert.deepEqual(errors, []);
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      { passed: true, requests: requests.length, data, conversation },
      null,
      2,
    ),
  );
  console.log(`Executor acceptance passed: ${artifacts}`);
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: join(artifacts, "failure.png") })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure.txt"),
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  }
  console.error(`Acceptance artifacts: ${artifacts}; isolated data: ${data}`);
  throw error;
} finally {
  await application?.close();
  await new Promise((resolve) => server.close(resolve));
}
