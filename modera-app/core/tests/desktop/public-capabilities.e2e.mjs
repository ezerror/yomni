import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";
const data = await mkdtemp(join(tmpdir(), "pal-public-"));
const artifacts = resolve(
  "artifacts/desktop",
  `public-capabilities-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const directory = join(data, "fixture"),
  id = "test.public-capabilities";
await mkdir(join(directory, "ui"), { recursive: true });
await writeFile(
  join(directory, "plugin.json"),
  JSON.stringify({
    apiVersion: 1,
    id,
    name: "公共层验收夹具",
    version: "1.0.0",
    permissions: ["pal.notifications.show"],
    lightweight: { frontend: "main" },
    frontends: { main: { root: "ui", entry: "index.html" } },
    declarations: {
      provides: { ui: [{ id: id + ".panel", slot: "pal.ui.panel" }] },
      consumes: {
        host: [
          "pal.toast",
          "pal.message",
          "pal.dialog",
          "pal.picker",
          "pal.tasks",
        ].map((id) => ({ id, reason: "公共层回归验证" })),
        commands: [{ id: "pal.fs.read", reason: "验证正式命令任务" }],
      },
    },
  }),
);
await writeFile(
  join(directory, "ui/index.html"),
  '<html><body><h1>公共层验收</h1><script src="index.js"></script></body></html>',
);
await writeFile(join(directory, "ui/index.js"), "window.palPlugin.ready();");
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env: { ...process.env, MODERA_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
  });
  const page = await setupAdministrator(app, await accountPage(app), {
    username: "publictest",
    password: "Public-test-123!",
    displayName: "公共层验收",
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [directory],
    });
  }, directory);
  expect(
    await page.evaluate(() => window.modera.plugins.importDirectory()),
  ).toMatchObject({ ok: true });
  expect(
    await page.evaluate(async (id) => {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      if (!ticket.ok) return ticket;
      return window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
    }, id),
  ).toMatchObject({ ok: true });
  await page.bringToFront();
  const surface = await page.evaluate(async (id) => {
    const surface = await window.modera.surfaces.mount({
      id: id + ".panel",
      projectId: "default",
      sessionId: "",
      locale: "zh-CN",
    });
    await window.modera.surfaces.layout(surface, {
      x: 400,
      y: 160,
      width: 640,
      height: 500,
      visible: true,
      mode: "dark",
      colors: { page: "#202124", ink: "#eeeeee", card: "#202124" },
    });
    return surface;
  }, id);
  let guest;
  await expect
    .poll(async () => {
      guest = await app.evaluate(
        ({ webContents }) =>
          webContents
            .getAllWebContents()
            .filter((w) => w.getURL().startsWith("df-plugin-ui://"))
            .at(-1)?.id,
      );
      return !!guest;
    })
    .toBe(true);
  const execute = (source) => {
    const parts = source.split(";");
    const last = parts.pop();
    source = `(async()=>{${parts.join(";")};return (${last});})()`;
    return app.evaluate(
      ({ webContents }, { guest, source }) =>
        webContents.fromId(guest).executeJavaScript(source),
      { guest, source },
    );
  };
  await expect
    .poll(() => execute("typeof window.palPlugin?.tasks?.submit"))
    .toBe("function");
  await execute(
    'window.toastHandle=await palPlugin.toast.show({text:"公共提示已送达",durationMs:10000});true',
  );
  await expect
    .poll(() =>
      execute(
        'document.querySelector("[data-pal-interactions]").textContent.includes("公共提示已送达")',
      ),
    )
    .toBe(true);
  await execute(
    'await window.toastHandle.close(); window.messageHandle=await palPlugin.message.show({text:"持续信息"}); await messageHandle.update({text:"信息已更新"}); true',
  );
  await expect
    .poll(() =>
      execute(
        'document.querySelector("[data-pal-interactions]").textContent.includes("信息已更新")',
      ),
    )
    .toBe(true);
  await execute(
    'window.answer="pending";palPlugin.dialog.prompt({title:"公共输入",label:"名称"}).then(value=>window.answer=value);true',
  );
  await expect
    .poll(() =>
      execute(
        '!!document.querySelector("[data-pal-interactions] dialog[open]")',
      ),
    )
    .toBe(true);
  await execute(
    'document.querySelector("[data-pal-interactions] dialog input").value="输入已返回";document.querySelector("[data-pal-interactions] dialog form").requestSubmit();true',
  );
  await expect.poll(() => execute("window.answer")).toBe("输入已返回");
  expect(
    await execute('await palPlugin.picker.directory({title:"选择目录"})'),
  ).toBe(directory);
  const result = await execute(
    'window.task=await palPlugin.tasks.submit({title:"公共命令任务",command:"pal.fs.read",input:{operation:"directory",path:".",offset:0},scope:"project",notify:"never"});await task.result();await task.snapshot()',
  );
  expect(result).toMatchObject({
    status: "succeeded",
    owner: id,
    binding: { projectId: "default" },
  });
  await page.getByRole("button", { name: /后台任务 ·/ }).click();
  await page
    .locator(".pal-public-tasks")
    .getByLabel("项目", { exact: true })
    .selectOption("");
  await page.getByLabel("显示完成记录").check();
  await expect(
    page.locator(".pal-task-card").filter({ hasText: "公共命令任务" }),
  ).toBeVisible();
  await page
    .locator(".pal-task-card")
    .filter({ hasText: "公共命令任务" })
    .locator("header button")
    .click();
  await page.getByRole("button", { name: "查看结果", exact: true }).click();
  await expect(page.locator(".pal-task-result")).toContainText("entries");
  expect(
    await execute(
      'const notification=await palPlugin.notification.publish({title:"公共消息",body:"复用消息中心"});await palPlugin.notification.update(notification.id,{body:"更新完成"});notification.source',
    ),
  ).toBe(id);
  await execute(
    'palPlugin.dialog.confirm({title:"重载取消"}).catch(()=>{});true',
  );
  await expect
    .poll(() =>
      execute(
        '!!document.querySelector("[data-pal-interactions] dialog[open]")',
      ),
    )
    .toBe(true);
  await app.evaluate(
    ({ webContents }, guest) => webContents.fromId(guest).reloadIgnoringCache(),
    guest,
  );
  await expect
    .poll(() => execute("typeof window.palPlugin?.tasks?.get"))
    .toBe("function");
  await expect
    .poll(() =>
      execute(
        'document.querySelectorAll("[data-pal-interactions] dialog[open]").length',
      ),
    )
    .toBe(0);
  expect(
    await execute(
      `(await (await palPlugin.tasks.get(${JSON.stringify(result.id)})).snapshot()).status`,
    ),
  ).toBe("succeeded");
  await execute(
    'window.cancelledAnswer="pending";palPlugin.dialog.confirm({title:"等待取消"}).then(value=>window.cancelledAnswer=value);true',
  );
  await expect
    .poll(() => execute('!!document.querySelector("dialog[open]")'))
    .toBe(true);
  await page.evaluate(
    (surface) => window.modera.surfaces.suspendPanel(surface),
    surface,
  );
  await expect.poll(() => execute("window.cancelledAnswer")).toBe(false);
  expect(errors).toEqual([]);
  await page.screenshot({ path: join(artifacts, "public-layer.png") });
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        passed: true,
        checks: [
          "toast",
          "message-update",
          "prompt",
          "picker",
          "command-task-result",
          "unified-task-list",
          "notification-reuse",
          "view-revocation",
          "reload-revocation-with-project-task-retention",
        ],
        errors,
      },
      null,
      2,
    ),
  );
  console.log(`Public capability desktop checks passed: ${artifacts}`);
} catch (error) {
  try {
    const page = app.windows().find((p) => !p.url().endsWith("#account"));
    await page?.screenshot({ path: join(artifacts, "failure.png") });
    await writeFile(
      join(artifacts, "failure-dom.txt"),
      (await page?.content()) ?? "",
    );
  } catch {}
  await writeFile(join(artifacts, "failure.txt"), String(error.stack ?? error));
  throw error;
} finally {
  await app?.close();
}
