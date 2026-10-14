import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

const data = await mkdtemp(join(tmpdir(), "modera-file-registration-"));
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
      role: "user",
      content: "Fixture",
      createdAt: new Date().toISOString(),
    },
  ],
}));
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
await mkdir(join(data, "plugins/file-manager"), { recursive: true });
await cp(
  resolve("../../plugins/plugin-file-manager/dist"),
  join(data, "plugins/file-manager/dist"),
  { recursive: true },
);
await cp(
  resolve("../../plugins/plugin-file-manager/plugin.json"),
  join(data, "plugins/file-manager/plugin.json"),
);
await mkdir(join(data, "plugins/review"));
await writeFile(
  join(data, "plugins/review/plugin.json"),
  JSON.stringify({
    apiVersion: 1,
    id: "example.review-fixture",
    name: "Review fixture",
    version: "1.0.0",
    main: "index.cjs",
    permissions: ["workspace.read"],
    contributions: ["commands", "uiMenus"],
  }),
);
await writeFile(
  join(data, "plugins/review/index.cjs"),
  `exports.activate = async () => ({
  commands: [{ id: "example.review-fixture.inspect", title: "Inspect", surfaceOnly: true, readOnly: true, requiredPermissions: ["workspace.read"], inputSchema: { type: "object", properties: { relativePath: { type: "string" } }, required: ["relativePath"], additionalProperties: false }, execute() {}, run: async (input, execution) => ({ selected: input.relativePath, root: execution.context.workspacePath, project: execution.context.projectId }) }],
  uiMenus: Array.from({ length: 5 }, (_, i) => ({ id: "example.review-fixture.item" + i, slot: "modera.file-manager.ui.file.menu", slotVersion: 1, title: "检查文件 " + i, command: "example.review-fixture.inspect" }))
});`,
);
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
    MODERA_TEST_DATA: data,
    MODERA_PLUGINS_DIR: join(data, "plugins"),
    ELECTRON_RENDERER_URL: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr.on("data", (bytes) => {
    hostLogs += bytes.toString();
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.modera);
  if (
    await page.evaluate(
      async () => (await window.modera.userAccounts.session()).setupRequired,
    )
  ) {
    await page.locator(".account-login").waitFor();
    await page.evaluate(
      (password) =>
        window.modera.userAccounts.setup({
          username: "files-test",
          displayName: "Files test",
          password,
        }),
      randomUUID(),
    );
  }
  await page.evaluate(async () => {
    for (const id of ["modera.file-manager", "example.review-fixture"]) {
      const ticket = await window.modera.plugins.prepareEnable(id, null, true);
      await window.modera.plugins.setEnabled(
        id,
        null,
        true,
        ticket.value.token,
      );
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

  const guest = async (project) =>
    app.evaluate(async ({ webContents }, projectId) => {
      for (const wc of webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith("df-plugin-ui://"))) {
        try {
          const context = await wc.executeJavaScript(
            "window.moderaPlugin.context.get()",
          );
          if (context.project.id === projectId) return wc.id;
        } catch {
          /* Suspended pages intentionally reject host calls. */
        }
      }
      return null;
    }, project);
  await expect.poll(() => guest("default")).not.toBeNull();
  const a = await guest("default");
  const execute = (id, source) =>
    app.evaluate(
      async ({ webContents }, { id, source }) =>
        webContents.fromId(id).executeJavaScript(source),
      { id, source },
    );
  await expect
    .poll(() => execute(a, "!!document.querySelector('.tree-row')"))
    .toBe(true);
  const readA = await execute(
    a,
    "window.moderaPlugin.commands.execute('modera.file-manager.read', {path:'same.txt'})",
  );
  expect(readA.result.content).toBe("A");
  await execute(a, "document.querySelector('.tree-main').click()");
  await expect
    .poll(() =>
      execute(a, "document.querySelector('.cm-content')?.textContent"),
    )
    .toBe("A");
  await app.evaluate(async ({ webContents }, id) => {
    const wc = webContents.fromId(id);
    await wc.executeJavaScript(
      "document.querySelector('.cm-content').focus();document.execCommand('selectAll')",
    );
    await wc.insertText("edited A");
  }, a);
  await expect
    .poll(() =>
      execute(a, "document.querySelector('.cm-content')?.textContent"),
    )
    .toBe("edited A");
  await expect(
    execute(
      a,
      "window.moderaPlugin.commands.execute('example.review-fixture.inspect', {relativePath:'same.txt'})",
    ),
  ).rejects.toThrow();
  const tickets = await execute(
    a,
    "window.moderaPlugin.ui.slots.items('modera.file-manager.ui.file.menu',{relativePath:'same.txt'})",
  );
  expect(tickets).toHaveLength(5);
  const reviewed = await execute(
    a,
    `window.moderaPlugin.ui.slots.execute(${JSON.stringify(tickets[0].ticket)})`,
  );
  expect(reviewed).toEqual({
    selected: "same.txt",
    root: join(data, "default"),
    project: "default",
  });
  await expect(
    execute(
      a,
      `window.moderaPlugin.ui.slots.execute(${JSON.stringify(tickets[0].ticket)})`,
    ),
  ).rejects.toThrow();

  // Mount through the actual file row menu and exercise its overflow search.
  await execute(
    a,
    `document.querySelector('.tree-row').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:80,clientY:100}))`,
  );
  await expect
    .poll(() =>
      execute(
        a,
        "document.querySelectorAll('.file-plugin-actions [role=menuitem]').length",
      ),
    )
    .toBe(3);
  await execute(
    a,
    `[...document.querySelectorAll('[role=menuitem]')].find(e=>/更多插件操作/.test(e.textContent)).click()`,
  );
  await expect
    .poll(() =>
      execute(
        a,
        "document.querySelectorAll('.file-plugin-actions [role=menuitem]').length",
      ),
    )
    .toBe(5);
  await execute(
    a,
    "window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))",
  );
  await execute(a, "window.moderaPlugin.context.retain(true)");

  // Watch the real native views during the first cold switch.
  await app.evaluate(({ WebContentsView, BrowserWindow }) => {
    globalThis.__fileFrames = [];
    const original = WebContentsView.prototype.setVisible;
    WebContentsView.prototype.setVisible = function (visible) {
      original.call(this, visible);
      if (!this.webContents.getURL().startsWith("df-plugin-ui://")) return;
      setImmediate(() =>
        globalThis.__fileFrames.push(
          BrowserWindow.getAllWindows()
            .flatMap((window) => window.contentView.children)
            .filter(
              (view) =>
                view.webContents?.getURL().startsWith("df-plugin-ui://") &&
                view.getVisible(),
            )
            .map((view) => view.webContents.id),
        ),
      );
    };
  });
  const staleTicket = await execute(
    a,
    "window.moderaPlugin.ui.slots.items('modera.file-manager.ui.file.menu',{relativePath:'same.txt'})",
  );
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
  await expect.poll(() => guest("second")).not.toBeNull();
  const b = await guest("second");
  expect(b).not.toBe(a);
  expect(
    (
      await execute(
        b,
        "window.moderaPlugin.commands.execute('modera.file-manager.read',{path:'same.txt'})",
      )
    ).result.content,
  ).toBe("B");
  await expect(
    execute(a, "window.moderaPlugin.context.get()"),
  ).rejects.toThrow();
  await expect(
    execute(
      b,
      `window.moderaPlugin.ui.slots.execute(${JSON.stringify(staleTicket[0].ticket)})`,
    ),
  ).rejects.toThrow();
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
  await expect.poll(() => guest("default")).toBe(a);
  await expect(
    execute(
      a,
      `window.moderaPlugin.ui.slots.execute(${JSON.stringify(staleTicket[0].ticket)})`,
    ),
  ).rejects.toThrow();
  expect(
    (
      await execute(
        a,
        "window.moderaPlugin.commands.execute('modera.file-manager.read',{path:'same.txt'})",
      )
    ).result.content,
  ).toBe("A");
  await expect
    .poll(() =>
      execute(a, "document.querySelector('.cm-content')?.textContent"),
    )
    .toBe("edited A");
  await execute(a, "window.moderaPlugin.setTheme('dark')");
  await expect
    .poll(() =>
      execute(
        a,
        "getComputedStyle(document.querySelector('.cm-editor')).backgroundColor",
      ),
    )
    .toBe("rgb(40, 44, 52)");
  await expect
    .poll(() =>
      execute(a, "document.querySelector('.cm-content')?.textContent"),
    )
    .toBe("edited A");
  await execute(a, "window.moderaPlugin.setTheme('light')");
  await expect
    .poll(() =>
      execute(
        a,
        "getComputedStyle(document.querySelector('.cm-editor')).backgroundColor",
      ),
    )
    .not.toBe("rgb(40, 44, 52)");
  const frames = await app.evaluate(() => globalThis.__fileFrames);
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every((frame) => frame.length > 0)).toBe(true);
  const artifacts = resolve("artifacts/desktop/file-manager-registration");
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: join(artifacts, "host.png") });
  const png = await app.evaluate(
    async ({ webContents }, id) =>
      (await webContents.fromId(id).capturePage()).toPNG().toString("base64"),
    a,
  );
  await writeFile(
    join(artifacts, "file-manager.png"),
    Buffer.from(png, "base64"),
  );
  console.log(
    JSON.stringify({
      commands: "read A/B and reject unadmitted",
      customMenuItems: tickets.length,
      samePageOnReturn: true,
      nativeFrames: frames.length,
      continuousPresentation: true,
      data,
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify(
      await app?.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => ({
          visible: window.isVisible(),
          children: window.contentView.children.map((view) => ({
            id: view.webContents?.id,
            visible: view.getVisible(),
            bounds: view.getBounds(),
          })),
        })),
      ),
    ),
  );
  console.error(hostLogs.slice(-6000));
  console.error(
    await app?.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .map((w) => ({ id: w.id, url: w.getURL() })),
    ),
  );
  console.error(
    (await app?.firstWindow())
      ? await (await app.firstWindow()).locator("body").innerText()
      : "No window",
  );
  console.error(
    await app?.evaluate(async ({ webContents }) =>
      Promise.all(
        webContents
          .getAllWebContents()
          .filter((w) => w.getURL().startsWith("df-plugin-ui://"))
          .map((w) =>
            w.executeJavaScript(
              `(async()=>{try{return {keys:Object.keys(window.moderaPlugin),context:await window.moderaPlugin.context.get(),body:document.body.innerText}}catch(e){return {error:String(e),keys:Object.keys(window.moderaPlugin||{}),body:document.body.innerText}}})()`,
            ),
          ),
      ),
    ),
  );
  throw error;
} finally {
  await app?.close();
}
