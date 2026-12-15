import { writePluginPackage } from "../../../../tools/test-plugin-package.mjs";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

const data = await mkdtemp(join(tmpdir(), "yomni-file-registration-"));
const projects = ["default", "second"];
await mkdir(join(data, "sessions/conversations"), { recursive: true });
const records = projects.map((projectId) => ({
  id: randomUUID(),
  projectId,
  title: projectId === "default" ? "Saved A" : "Saved B",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  messages: [
    {
      id: randomUUID(),
      role: "assistant",
      content: `Fixture [打开引用目录](file:///${join(data, "second").replaceAll("\\", "/")})`,
      createdAt: new Date().toISOString(),
    },
  ],
}));
for (const record of records) {
  const callId = randomUUID();
  record.messages = [
    {
      id: randomUUID(),
      role: "user",
      content: "List directory",
      createdAt: record.createdAt,
    },
    {
      id: randomUUID(),
      role: "assistant",
      content: "Listing",
      createdAt: record.createdAt,
      toolCalls: [
        {
          id: callId,
          name: "filesystem_read",
          title: "读取文件或目录",
          input: { path: join(data, "second") },
        },
      ],
    },
    {
      id: randomUUID(),
      role: "tool",
      content: JSON.stringify({
        type: "directory",
        path: join(data, "second"),
        entries: [{ name: "same.txt", type: "file" }],
      }),
      toolCallId: callId,
      createdAt: record.createdAt,
    },
    {
      id: randomUUID(),
      role: "assistant",
      content: "Done",
      createdAt: record.createdAt,
    },
  ];
}
for (const record of records)
  await writeFile(
    join(data, "sessions/conversations", record.id + ".json"),
    JSON.stringify(record),
  );
await writeFile(
  join(data, "sessions/index.json"),
  JSON.stringify(records.map(({ messages, createdAt, ...summary }) => summary)),
);
for (const id of projects) {
  await mkdir(join(data, id));
  await writeFile(join(data, id, "same.txt"), id === "default" ? "A" : "B");
}
const bundled = await prepareBundledPlugins(
  ["yomni.file-manager", "yomni.filesystem"],
  join(data, "bundled-cache"),
);
for (const name of ["file-manager", "filesystem"]) {
  await mkdir(join(data, "plugins", name), { recursive: true });
  await cp(join(bundled, name), join(data, "plugins", name), {
    recursive: true,
  });
}
if (
  process.env.YOMNI_TEST_FILE_MANAGER_DIRECTORY ??
  process.env.YOMNI_TEST_FILE_MANAGER_DIRECTORY
) {
  const source = resolve(
    process.env.YOMNI_TEST_FILE_MANAGER_DIRECTORY ??
      process.env.YOMNI_TEST_FILE_MANAGER_DIRECTORY,
  );
  await Promise.all(
    ["package.json", "yomni-manifest.json"].map((file) =>
      cp(join(source, `${file}`), join(data, `plugins/file-manager/${file}`)),
    ),
  );
  await cp(join(source, "dist"), join(data, "plugins/file-manager/dist"), {
    recursive: true,
  });
}
await mkdir(join(data, "plugins/review"));
const inspectionCommand = {
  id: "example.review-fixture.inspect",
  title: "Inspect",
  readOnly: true,
  requiredPermissions: ["yomni.fs.read"],
  inputSchema: {
    type: "object",
    properties: { relativePath: { type: "string" } },
    required: ["relativePath"],
    additionalProperties: false,
  },
};
const inspectionSlots = [
  {
    id: "example.review-fixture.isolated-item",
    target: { slot: "example.slot-demo.menu", version: 1 },
    commands: [inspectionCommand.id],
    content: {
      title: "检查隔离页面文件",
      command: inspectionCommand.id,
      input: { relativePath: { from: "context", path: "file.relativePath" } },
    },
  },
  ...Array.from({ length: 55 }, (_, i) => ({
    id: "example.review-fixture.item" + String(i).padStart(2, "0"),
    target: { slot: "yomni.file-manager.ui.file.menu", version: 1 },
    commands: [inspectionCommand.id],
    content: {
      title: "检查文件 " + i,
      command: inspectionCommand.id,
      input: { relativePath: { from: "context", path: "file.relativePath" } },
    },
  })),
  {
    id: "example.review-fixture.ball",
    target: { slot: "example.slot-demo.widgets", version: 1 },
    commands: [inspectionCommand.id],
    content: {
      component: { module: "floating", export: "default" },
      props: { api: "cannot override host api" },
    },
  },
  {
    id: "example.review-fixture.bad",
    target: { slot: "example.slot-demo.widgets", version: 1 },
    content: { component: { module: "bad", export: "default" }, props: {} },
  },
];
await writePluginPackage(join(data, "plugins/review/"), {
  apiVersion: 1,
  id: "example.review-fixture",
  name: "Review fixture",
  version: "1.0.0",
  main: "index.cjs",
  permissions: ["yomni.fs.read"],
  contributions: ["commands", "slotContributions"],
  declarations: {
    provides: { commands: [inspectionCommand] },
    consumes: {
      commands: [
        { id: "yomni.file-manager.read", reason: "Inspect the selected file" },
      ],
      slots: inspectionSlots,
    },
  },
  requiresHost: { "yomni.plugin.slots": 1 },
  hostRenderers: {
    floating: { root: "ui", entry: "floating.js" },
    bad: { root: "ui", entry: "bad.js" },
  },
});
await writeFile(
  join(data, "plugins/review/index.cjs"),
  `exports.activate = async () => ({
    commands:[{...${JSON.stringify(inspectionCommand)},run:async(input,execution)=>({selected:input.relativePath,root:execution.context.workspacePath,project:execution.context.projectId,content:(await execution.command.execute("yomni.file-manager.read",{path:input.relativePath})).result.content})}],
    slotContributions:${JSON.stringify(inspectionSlots)}
  });`,
);
await mkdir(join(data, "plugins/review/ui"), { recursive: true });
await writeFile(
  join(data, "plugins/review/ui/floating.js"),
  `const React=globalThis.__yomniTrustedRenderer.react; export default function Ball({api}) {const [text,setText]=React.useState("检查当前项目文件");return React.createElement("button",{onClick:async()=>{const result=await api.command.execute("example.review-fixture.inspect",{relativePath:"same.txt"});setText("检查完成："+result.content);}},text);}`,
);
await writeFile(
  join(data, "plugins/review/ui/bad.js"),
  `export default function Bad(){throw new Error("Intentional test widget failure");}`,
);
await mkdir(join(data, "plugins/slot-demo/ui"), { recursive: true });
const demoSlots = [
  {
    id: "example.slot-demo.widgets",
    version: 1,
    kind: { id: "yomni.ui.floating-widget", version: 1 },
  },
  {
    id: "example.slot-demo.menu",
    version: 1,
    kind: { id: "yomni.ui.file.menu", version: 1 },
  },
];
await writePluginPackage(join(data, "plugins/slot-demo/"), {
  apiVersion: 1,
  id: "example.slot-demo",
  name: "Slot demo",
  version: "1.0.0",
  main: "index.cjs",
  permissions: ["yomni.fs.read"],
  contributions: ["slots"],
  declarations: {
    provides: {
      slots: demoSlots,
      ui: [
        { id: "example.slot-demo.isolated", slot: "yomni.ui.panel" },
        { id: "example.slot-demo.panel", slot: "yomni.ui.panel" },
      ],
    },
  },
  extensions: ["yomni.ui.panel"],
  requiresHost: { "yomni.plugin.slots": 1, "yomni.plugin.hostPanel": 1 },
  frontends: { isolated: { root: "isolated", entry: "index.html" } },
  hostRenderers: { main: { root: "ui", entry: "main.js" } },
});
await writeFile(
  join(data, "plugins/slot-demo/index.cjs"),
  `exports.activate=async()=>({slots:${JSON.stringify(demoSlots)},ui:[{id:"example.slot-demo.isolated",slot:"yomni.ui.panel",scope:"project",frontend:"isolated",requiredPermissions:["yomni.fs.read"],launcher:{title:"隔离插槽演示",icon:"box"},render:async()=>({title:"隔离插槽演示",children:[]})},{id:"example.slot-demo.panel",slot:"yomni.ui.panel",scope:"project",hostRenderer:"main",requiredPermissions:["yomni.fs.read"],launcher:{title:"插槽演示",icon:"box"},render:async()=>({title:"插槽演示",children:[]})}]});`,
);
await mkdir(join(data, "plugins/slot-demo/isolated"), { recursive: true });
await writeFile(
  join(data, "plugins/slot-demo/isolated/index.html"),
  `<!doctype html><html><body><output id="status">loading</output><button id="inspect">inspect</button><script src="./main.js"></script></body></html>`,
);
await writeFile(
  join(data, "plugins/slot-demo/isolated/main.js"),
  `
(async()=>{try{const api=window.yomniPlugin;await api.ready();const mount=await api.slots.mount({slot:"example.slot-demo.menu",context:{file:{relativePath:"same.txt"}}});let item;mount.subscribe(snapshot=>{item=snapshot.contributions[0];document.querySelector('#status').textContent=item?'ready':'empty';},error=>document.querySelector('#status').textContent=String(error));document.querySelector('#inspect').onclick=async()=>{try{const result=await mount.invoke(item,{command:'example.review-fixture.inspect',input:{relativePath:'same.txt'}});document.querySelector('#status').textContent='isolated:'+result.content;}catch(error){document.querySelector('#status').textContent=String(error);}};}catch(error){document.querySelector('#status').textContent=String(error);}})();
`,
);
const require = createRequire(import.meta.url);
await mkdir(join(data, "plugins/fs-preview/ui"), { recursive: true });
await writePluginPackage(join(data, "plugins/fs-preview/"), {
  apiVersion: 1,
  id: "example.fs-preview",
  name: "文件授权预览",
  version: "1.0.0",
  lightweight: { frontend: "main" },
  frontends: { main: { root: "ui", entry: "index.html" } },
  extensions: ["yomni.ui.panel"],
  declarations: {
    provides: {
      ui: [{ id: "example.fs-preview.panel", slot: "yomni.ui.panel" }],
    },
    consumes: {
      commands: [
        { id: "yomni.fs.read", reason: "预览授权文件" },
        { id: "yomni.fs.write", reason: "保存授权文件" },
      ],
    },
  },
});
await writeFile(
  join(data, "plugins/fs-preview/ui/index.html"),
  '<!doctype html><html><body><output id="fs-status">loading</output><script src="./panel.js"></script></body></html>',
);
await writeFile(
  join(data, "plugins/fs-preview/ui/panel.js"),
  'window.readFs=(input)=>window.yomniPlugin.command.execute("yomni.fs.read",input);window.writeFs=(input)=>window.yomniPlugin.command.execute("yomni.fs.write",input);window.yomniPlugin.ready().then(()=>document.querySelector("#fs-status").textContent="ready");',
);
const reactExports = Object.keys(require("react")).filter(
  (key) => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) && key !== "default",
);
await build({
  stdin: {
    contents: `import React from "react"; import {useSlots} from ${JSON.stringify(resolve("../../packages/plugin-sdk/src/slot-react.tsx"))}; export default function Demo({api,active}){const slot=useSlots({api,slot:"example.slot-demo.widgets",context:{},active});return React.createElement("section",null,React.createElement("h2",null,"UI 插槽演示"),slot.error,slot.render());}`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  outfile: join(data, "plugins/slot-demo/ui/main.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  jsx: "transform",
  tsconfigRaw: { compilerOptions: { jsx: "react" } },
  plugins: [
    {
      name: "shared-react",
      setup(build) {
        build.onResolve({ filter: /^react$/ }, () => ({
          path: "react",
          namespace: "shared",
        }));
        build.onLoad({ filter: /.*/, namespace: "shared" }, () => ({
          contents: `const R=globalThis.__yomniTrustedRenderer.react;export default R;${reactExports.map((key) => `export const ${key}=R.${key};`).join("")}`,
          loader: "js",
        }));
      },
    },
  ],
});
await writeFile(
  join(data, "projects.json"),
  JSON.stringify({
    activeId: "default",
    items: projects.map((id) => ({
      id,
      name: id === "default" ? "项目 A" : "项目 B",
      source: "local",
      path: join(data, id),
    })),
  }),
);
let app;
let hostLogs = "";
try {
  const env = {
    ...process.env,
    YOMNI_TEST_DATA: data,
    YOMNI_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  console.log("Launching", data);
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr.on("data", (bytes) => {
    hostLogs += bytes.toString();
  });
  console.log("Launched");
  let page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  console.log("Window ready");
  page.on("pageerror", (error) => console.error("RENDERER:", error.message));
  await page.waitForFunction(() => !!window.yomni);
  if (
    await page.evaluate(
      async () => (await window.yomni.userAccounts.session()).setupRequired,
    )
  ) {
    await page.evaluate(
      (password) =>
        window.yomni.userAccounts.setup({
          username: "files-test",
          displayName: "Files test",
          password,
        }),
      randomUUID(),
    );
  }
  await expect
    .poll(
      () =>
        app
          .windows()
          .filter((window) => window.url().endsWith("/renderer/index.html"))
          .length,
    )
    .toBeGreaterThan(0);
  page = app
    .windows()
    .find((window) => window.url().endsWith("/renderer/index.html"));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.error("PAGE CONSOLE:", message.text());
  });
  await expect(page.locator(".window-titlebar")).toBeVisible();
  console.log("Account ready");
  await page.evaluate(async () => {
    for (const id of [
      "yomni.file-manager",
      "yomni.filesystem",
      "example.review-fixture",
      "example.slot-demo",
      "example.fs-preview",
    ]) {
      const ticket = await window.yomni.plugins.prepareEnable(id, true);
      await window.yomni.plugins.setEnabled(id, true, ticket.value.token);
    }
  });
  await page
    .locator(".project-row")
    .getByRole("button", { name: "项目 A", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved A" })
    .first()
    .click();
  await page.locator(".panel-toggle").click();
  await page
    .getByRole("button", { name: /文件管理器|File Manager/ })
    .first()
    .click();

  const panel = () =>
    page.locator("[data-host-plugin-panel]").filter({ visible: true });
  await expect(
    panel().getByRole("treeitem", { name: "same.txt", exact: true }),
  ).toBeVisible();
  await panel()
    .getByRole("treeitem", { name: "same.txt", exact: true })
    .click();
  await expect(
    panel()
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox"),
  ).toHaveText("A");
  await panel()
    .locator(".file-pane:not([inert]) .editor-host")
    .getByRole("textbox")
    .click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("edited A");
  await page
    .locator(".project-row")
    .getByRole("button", { name: "项目 B", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved B" })
    .first()
    .click();
  await expect(
    panel().locator(".tree-titlebar").getByText("second", { exact: true }),
  ).toBeVisible();
  await panel()
    .getByRole("treeitem", { name: "same.txt", exact: true })
    .click();
  await expect(
    panel()
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox"),
  ).toHaveText("B");
  await page
    .locator(".project-row")
    .getByRole("button", { name: "项目 A", exact: true })
    .first()
    .click();
  await page
    .locator(".conversation-row")
    .filter({ hasText: "Saved A" })
    .first()
    .click();
  await expect(
    panel()
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox"),
  ).toHaveText("edited A");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send(
      "app:plugin-theme-request",
      "dark",
    ),
  );
  await expect(panel().locator("main.shell")).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await expect(
    panel()
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox"),
  ).toHaveText("edited A");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send(
      "app:plugin-theme-request",
      "light",
    ),
  );

  await panel()
    .getByRole("treeitem", { name: "same.txt", exact: true })
    .hover();
  await panel().locator('[data-type="context-menu-trigger"]').click();
  await expect(
    page.getByRole("menuitem", { name: /^检查文件 0 / }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^检查文件 / })).toHaveCount(
    3,
  );
  await page.getByRole("menuitem", { name: /更多插件操作/ }).click();
  await expect(page.getByRole("menuitem", { name: /^检查文件 / })).toHaveCount(
    50,
  );
  await page.getByRole("menuitem", { name: "下一页", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^检查文件 / })).toHaveCount(
    5,
  );
  await page.getByRole("textbox", { name: "搜索插件操作" }).fill("检查文件 0");
  await expect(page.getByRole("menuitem", { name: /^检查文件 / })).toHaveCount(
    1,
  );
  await page.getByRole("menuitem", { name: /^检查文件 0 / }).click();
  await page.waitForTimeout(150);
  await expect(panel().getByText("Error: Slot disposed")).toHaveCount(0);
  const result = await page.evaluate(
    async ({ sessionId, directory }) => {
      const request = {
        id: "yomni.file-manager.panel",
        sessionId,
        locale: "en",
        resource: JSON.stringify({ path: directory }),
      };
      const opened = await window.yomni.plugins.hostPanelOpen(request);
      const listing = await window.yomni.plugins.hostPanelCall(
        opened.token,
        "command",
        { id: "yomni.file-manager.list", input: { path: "" } },
      );
      const mounted = await window.yomni.plugins.hostPanelCall(
        opened.token,
        "slots",
        {
          operation: "mount",
          slot: "yomni.file-manager.ui.file.menu",
          context: { file: { relativePath: "same.txt" } },
        },
      );
      const inspected = await window.yomni.plugins.hostPanelCall(
        opened.token,
        "slots",
        {
          operation: "invoke",
          mount: mounted.id,
          handle: mounted.snapshot.contributions[0].handle,
          command: "example.review-fixture.inspect",
          input: { relativePath: "same.txt" },
        },
      );
      await window.yomni.plugins.hostPanelCall(opened.token, "suspend");
      let rejected = false;
      try {
        await window.yomni.plugins.hostPanelCall(opened.token, "command", {
          id: "yomni.file-manager.read",
          input: { path: "same.txt" },
        });
      } catch {
        rejected = true;
      }
      await window.yomni.plugins.hostPanelCall(opened.token, "close");
      return {
        rootName: opened.view.data.rootName,
        listing,
        inspected,
        rejected,
      };
    },
    { sessionId: records[0].id, directory: join(data, "second") },
  );
  expect(result.rootName).toBe("second");
  expect(result.listing.result.entries.map((item) => item.name)).toEqual([
    "same.txt",
  ]);
  expect(result.inspected.selected).toBe("same.txt");
  expect(result.inspected.root).toBe(join(data, "default"));
  expect(result.rejected).toBe(true);
  await page
    .getByText(/用时.*秒/)
    .first()
    .click();
  const directoryLink = page.getByRole("link", {
    name: join(data, "second"),
    exact: true,
  });
  if (!(await directoryLink.isVisible())) {
    const group = page.locator(".yomni-agent-tool-group-toggle").first();
    if (await group.isVisible()) await group.click();
    if (!(await directoryLink.isVisible()))
      await page.locator(".yomni-tool-execution-summary").first().click();
  }
  await directoryLink.click();
  await expect(
    panel().locator(".tree-titlebar").getByText("second", { exact: true }),
  ).toBeVisible();
  await expect(panel().getByText("Error: Slot disposed")).toHaveCount(0);
  await panel()
    .getByRole("treeitem", { name: "same.txt", exact: true })
    .click();
  await expect(
    panel()
      .locator(".file-pane:not([inert]) .editor-host")
      .getByRole("textbox"),
  ).toHaveText("B");
  const isolated = await app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith("yomni-plugin-ui://")).length,
  );
  expect(isolated).toBe(0);
  await mkdir("artifacts/desktop/file-manager-host", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/file-manager-host/host.png",
  });
  await page.evaluate(() =>
    window.yomni.plugins.setEnabled("yomni.file-manager", false),
  );
  await expect(page.locator("[data-host-plugin-panel]")).toHaveCount(0);
  await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.file-manager",
      true,
    );
    await window.yomni.plugins.setEnabled(
      "yomni.file-manager",
      true,
      ticket.value.token,
    );
  });
  await expect(
    panel().locator(".tree-titlebar").getByText("second", { exact: true }),
  ).toBeVisible();
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    const workspace = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().endsWith("/renderer/index.html"),
    );
    workspace.webContents.send("surfaces:open-panel", {
      id: "example.slot-demo.panel",
      sessionId,
      title: "插槽演示",
    });
  }, records[0].id);
  await expect(
    page.getByRole("heading", { name: "UI 插槽演示" }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "插件组件加载失败" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "检查当前项目文件", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "检查完成：A", exact: true }),
  ).toBeVisible();
  await page.evaluate(() =>
    window.yomni.plugins.setEnabled("example.review-fixture", false),
  );
  await expect(
    page.getByRole("button", { name: "检查完成：A", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable(
      "example.review-fixture",
      true,
    );
    await window.yomni.plugins.setEnabled(
      "example.review-fixture",
      true,
      ticket.value.token,
    );
  });
  await expect(
    page.getByRole("button", { name: "检查当前项目文件", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "artifacts/desktop/file-manager-host/slots.png",
  });
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    BrowserWindow.getAllWindows()
      .find((window) =>
        window.webContents.getURL().endsWith("/renderer/index.html"),
      )
      .webContents.send("surfaces:open-panel", {
        id: "example.slot-demo.isolated",
        sessionId,
        title: "隔离插槽演示",
      });
  }, records[0].id);
  const guestStatus = () =>
    app.evaluate(async ({ webContents }) => {
      for (const guest of webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith("yomni-plugin-ui://"))) {
        try {
          const value = await guest.executeJavaScript(
            "document.querySelector('#status')?.textContent",
          );
          if (value) return value;
        } catch {}
      }
      return "missing";
    });
  await expect.poll(guestStatus).toBe("ready");
  await app.evaluate(async ({ webContents }) => {
    for (const guest of webContents
      .getAllWebContents()
      .filter((w) => w.getURL().startsWith("yomni-plugin-ui://"))) {
      await guest
        .executeJavaScript("document.querySelector('#inspect')?.click()")
        .catch(() => {});
    }
  });
  await expect.poll(guestStatus).toBe("isolated:A");
  await app.evaluate(
    ({ BrowserWindow }, sessionId) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().endsWith("/renderer/index.html"))
        .webContents.send("surfaces:open-panel", {
          id: "example.fs-preview.panel",
          sessionId,
          title: "文件授权预览",
        }),
    records[0].id,
  );
  const fsGuest = (expression) =>
    app.evaluate(async ({ webContents }, expression) => {
      for (const guest of webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith("yomni-plugin-ui://"))) {
        if (
          await guest
            .executeJavaScript('!!document.querySelector("#fs-status")')
            .catch(() => false)
        )
          return guest.executeJavaScript(expression);
      }
      return "missing";
    }, expression);
  await expect
    .poll(() => fsGuest('document.querySelector("#fs-status")?.textContent'))
    .toBe("ready");
  expect((await fsGuest('window.readFs({path:"same.txt"})')).content).toBe("A");
  const outside = join(data, "second", "same.txt");
  expect(
    await fsGuest(
      `window.readFs({path:${JSON.stringify(outside)}}).then(()=>"unexpected",e=>String(e))`,
    ),
  ).toContain("PermissionDenied");
  await app.evaluate(
    ({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [directory],
      });
    },
    join(data, "second"),
  );
  await page.evaluate(() =>
    window.yomni.plugins.fileAccess.choose(
      "example.fs-preview",
      "default",
      false,
    ),
  );
  expect(
    (await fsGuest(`window.readFs({path:${JSON.stringify(outside)}})`)).content,
  ).toBe("B");
  expect(
    await fsGuest(
      `window.writeFs({operation:"create",path:${JSON.stringify(join(data, "second", "granted.txt"))}}).then(()=>"unexpected",e=>String(e))`,
    ),
  ).toContain("PermissionDenied");
  await page.evaluate(() =>
    window.yomni.plugins.fileAccess.choose("example.fs-preview", "default", true),
  );
  await fsGuest(
    `window.writeFs({operation:"create",path:${JSON.stringify(join(data, "second", "granted.txt"))}})`,
  );
  await page.evaluate(async () => {
    for (const grant of await window.yomni.plugins.fileAccess.list(
      "example.fs-preview",
      "default",
    ))
      await window.yomni.plugins.fileAccess.remove(
        "example.fs-preview",
        grant.id,
      );
  });
  expect(
    await fsGuest(
      `window.readFs({path:${JSON.stringify(outside)}}).then(()=>"unexpected",e=>String(e))`,
    ),
  ).toContain("PermissionDenied");
  console.log(
    "File commands: file manager editing, references, themes, cross-plugin menus, lightweight reads, external read/write grants and revocation passed.",
  );
} catch (error) {
  console.error(hostLogs);
  const failedPage =
    app &&
    app
      .windows()
      .find((window) => window.url().endsWith("/renderer/index.html"));
  if (failedPage)
    await failedPage
      .screenshot({ path: "artifacts/desktop/file-manager-host/failed.png" })
      .catch(() => {});
  if (failedPage) console.error(await failedPage.locator("body").innerText());
  if (app)
    console.error(
      "GUEST URLS",
      await app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().map((w) => w.getURL()),
      ),
    );
  throw error;
} finally {
  await app?.close();
}
