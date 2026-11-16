import { build } from "esbuild";
import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { _electron as electron, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountPage, setupAdministrator } from "./account-pages.mjs";
const data = await mkdtemp(join(tmpdir(), "yomni-public-"));
const artifacts = resolve(
  "artifacts/desktop",
  `public-capabilities-${Date.now()}`,
);
await mkdir(artifacts, { recursive: true });
const directory = join(data, "fixture"),
  id = "test.public-capabilities";
await mkdir(join(directory, "ui"), { recursive: true });
await writePluginPackage(directory, {
  apiVersion: 1,
  id,
  name: "公共层验收夹具",
  version: "1.0.0",
  permissions: ["yomni.notifications.show"],
  lightweight: { frontend: "main" },
  frontends: { main: { root: "ui", entry: "index.html" } },
  declarations: {
    provides: { ui: [{ id: id + ".panel", slot: "yomni.ui.panel" }] },
    consumes: {
      commands: [
        { id: "yomni.fs.read", reason: "Test command task" },
        { id: "yomni.toast.show", reason: "Public interaction test" },
        {
          id: "yomni.host.interaction.close",
          reason: "Public interaction test",
        },
        {
          id: "yomni.host.interaction.list",
          reason: "Public interaction test",
        },
        {
          id: "yomni.host.interaction.respond",
          reason: "Public interaction test",
        },
        {
          id: "yomni.host.interaction.action",
          reason: "Public interaction test",
        },
        { id: "yomni.message.show", reason: "Public interaction test" },
        { id: "yomni.message.update", reason: "Public interaction test" },
        { id: "yomni.notification.publish", reason: "Public interaction test" },
        { id: "yomni.notification.update", reason: "Public interaction test" },
        { id: "yomni.dialog.alert", reason: "Public interaction test" },
        { id: "yomni.dialog.confirm", reason: "Public interaction test" },
        { id: "yomni.dialog.prompt", reason: "Public interaction test" },
        { id: "yomni.picker.directory", reason: "Public interaction test" },
        { id: "yomni.picker.files", reason: "Public interaction test" },
        { id: "yomni.tasks.submit", reason: "Public interaction test" },
        { id: "yomni.tasks.list", reason: "Public interaction test" },
        { id: "yomni.tasks.snapshot", reason: "Public interaction test" },
        { id: "yomni.tasks.cancel", reason: "Public interaction test" },
        { id: "yomni.tasks.result", reason: "Public interaction test" },
      ],
    },
  },
});
await writeFile(
  join(directory, "ui/index.html"),
  '<html><body><h1>公共层验收</h1><script src="index.js"></script></body></html>',
);
await build({
  stdin: {
    contents:
      'import { yomni } from "@yomni/plugin-sdk"; window.importedYomni = yomni; yomni.ready();',
    resolveDir: process.cwd(),
    loader: "js",
  },
  outfile: join(directory, "ui/index.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  tsconfigRaw: { compilerOptions: {} },
});
let app;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env: { ...process.env, YOMNI_TEST_DATA: data, ELECTRON_RENDERER_URL: "" },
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
    await page.evaluate(() => window.yomni.plugins.importDirectory()),
  ).toMatchObject({ ok: true });
  expect(
    await page.evaluate(async (id) => {
      const ticket = await window.yomni.plugins.prepareEnable(id, true);
      if (!ticket.ok) return ticket;
      return window.yomni.plugins.setEnabled(id, true, ticket.value.token);
    }, id),
  ).toMatchObject({ ok: true });
  await page.bringToFront();
  const surface = await page.evaluate(async (id) => {
    const surface = await window.yomni.surfaces.mount({
      id: id + ".panel",
      projectId: "default",
      sessionId: "",
      locale: "zh-CN",
    });
    await window.yomni.surfaces.layout(surface, {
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
            .filter((w) => w.getURL().startsWith("yomni-plugin-ui://"))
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
    .poll(() => execute("typeof window.importedYomni?.tasks?.submit"))
    .toBe("function");
  await execute(
    'window.toastHandle=await yomniPlugin.toast.show({text:"公共提示已送达",durationMs:10000});true',
  );
  await expect
    .poll(() =>
      execute(
        'document.querySelector("[data-yomni-interactions]").textContent.includes("公共提示已送达")',
      ),
    )
    .toBe(true);
  await execute(
    'await window.toastHandle.close(); window.messageHandle=await yomniPlugin.message.show({text:"持续信息"}); await messageHandle.update({text:"信息已更新"}); true',
  );
  await expect
    .poll(() =>
      execute(
        'document.querySelector("[data-yomni-interactions]").textContent.includes("信息已更新")',
      ),
    )
    .toBe(true);
  await execute(
    'window.answer="pending";yomniPlugin.dialog.prompt({title:"公共输入",label:"名称"}).then(value=>window.answer=value);true',
  );
  await expect
    .poll(() =>
      execute(
        '!!document.querySelector("[data-yomni-interactions] dialog[open]")',
      ),
    )
    .toBe(true);
  await execute(
    'document.querySelector("[data-yomni-interactions] dialog input").value="输入已返回";document.querySelector("[data-yomni-interactions] dialog form").requestSubmit();true',
  );
  await expect.poll(() => execute("window.answer")).toBe("输入已返回");
  expect(
    await execute('await yomniPlugin.picker.directory({title:"选择目录"})'),
  ).toBe(directory);
  const result = await execute(
    'window.task=await yomniPlugin.tasks.submit({title:"公共命令任务",command:"yomni.fs.read",input:{operation:"directory",path:".",offset:0},scope:"project",notify:"never"});await task.result();await task.snapshot()',
  );
  expect(result).toMatchObject({
    status: "succeeded",
    owner: id,
    binding: { projectId: "default" },
  });
  await page.getByRole("button", { name: /后台任务 ·/ }).click();
  await page
    .locator(".yomni-public-tasks")
    .getByLabel("项目", { exact: true })
    .selectOption("");
  await page.getByLabel("显示完成记录").check();
  await expect(
    page.locator(".yomni-task-card").filter({ hasText: "公共命令任务" }),
  ).toBeVisible();
  await page
    .locator(".yomni-task-card")
    .filter({ hasText: "公共命令任务" })
    .locator("header button")
    .click();
  await page.getByRole("button", { name: "查看结果", exact: true }).click();
  await expect(page.locator(".yomni-task-result")).toContainText("entries");
  expect(
    await execute(
      'const notification=await yomniPlugin.notification.publish({title:"公共消息",body:"复用消息中心"});await yomniPlugin.notification.update(notification.id,{body:"更新完成"});notification.source',
    ),
  ).toBe(id);
  await execute(
    'yomniPlugin.dialog.confirm({title:"重载取消"}).catch(()=>{});true',
  );
  await expect
    .poll(() =>
      execute(
        '!!document.querySelector("[data-yomni-interactions] dialog[open]")',
      ),
    )
    .toBe(true);
  await app.evaluate(
    ({ webContents }, guest) => webContents.fromId(guest).reloadIgnoringCache(),
    guest,
  );
  await expect
    .poll(() => execute("typeof window.importedYomni?.tasks?.get"))
    .toBe("function");
  await expect
    .poll(() =>
      execute(
        'document.querySelectorAll("[data-yomni-interactions] dialog[open]").length',
      ),
    )
    .toBe(0);
  expect(
    await execute(
      `(await (await yomniPlugin.tasks.get(${JSON.stringify(result.id)})).snapshot()).status`,
    ),
  ).toBe("succeeded");
  await execute(
    'window.cancelledAnswer="pending";yomniPlugin.dialog.confirm({title:"等待取消"}).then(value=>window.cancelledAnswer=value,()=>window.cancelledAnswer="cancelled");true',
  );
  await expect
    .poll(() => execute('!!document.querySelector("dialog[open]")'))
    .toBe(true);
  await page.evaluate(
    (surface) => window.yomni.surfaces.suspendPanel(surface),
    surface,
  );
  await expect.poll(() => execute("window.cancelledAnswer")).toBe("cancelled");
  await expect
    .poll(() => execute('document.querySelectorAll("dialog[open]").length'))
    .toBe(0);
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
    await writeFile(
      join(artifacts, "guest-diagnostics.json"),
      JSON.stringify(
        await app.evaluate(async ({ webContents }) => {
          const guest = webContents
            .getAllWebContents()
            .find((item) => item.getURL().startsWith("yomni-plugin-ui://"));
          return guest?.executeJavaScript(
            `(async()=>({html:document.body.innerHTML,list:await yomniPlugin.command.execute("yomni.host.interaction.list",{}).catch(e=>String(e))}))()`,
          );
        }),
        null,
        2,
      ),
    );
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
