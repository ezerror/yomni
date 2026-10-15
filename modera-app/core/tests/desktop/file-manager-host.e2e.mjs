import { _electron as electron, expect } from "@playwright/test";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";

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
  ["modera.file-manager", "modera.filesystem"],
  join(data, "bundled-cache"),
);
for (const name of ["file-manager", "filesystem"]) {
  await mkdir(join(data, "plugins", name), { recursive: true });
  await cp(join(bundled, name), join(data, "plugins", name), {
    recursive: true,
  });
}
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
  console.log("Launching", data);
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  app.process().stderr.on("data", (bytes) => {
    hostLogs += bytes.toString();
  });
  console.log("Launched");
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  console.log("Window ready");
  page.on("pageerror", (error) => console.error("RENDERER:", error.message));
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
  console.log("Account ready");
  await page.evaluate(async () => {
    for (const id of [
      "modera.file-manager",
      "modera.filesystem",
      "example.review-fixture",
    ]) {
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

  const panel = () =>
    page.locator("[data-host-plugin-panel]").filter({ visible: true });
  await expect(
    panel().getByRole("button", { name: "same.txt", exact: true }),
  ).toBeVisible();
  await panel().getByRole("button", { name: "same.txt", exact: true }).click();
  await expect(panel().locator(".cm-content")).toHaveText("A");
  await panel().locator(".cm-content").click();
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
  await expect(panel().getByText("second", { exact: true })).toBeVisible();
  await panel().getByRole("button", { name: "same.txt", exact: true }).click();
  await expect(panel().locator(".cm-content")).toHaveText("B");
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
  await expect(panel().locator(".cm-content")).toHaveText("edited A");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send(
      "app:plugin-theme-request",
      "dark",
    ),
  );
  await expect(panel().locator(".cm-editor")).toHaveCSS(
    "background-color",
    "rgb(40, 44, 52)",
  );
  await expect(panel().locator(".cm-content")).toHaveText("edited A");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.send(
      "app:plugin-theme-request",
      "light",
    ),
  );

  await panel()
    .getByRole("button", { name: /Actions for same.txt|same.txt 的文件操作/ })
    .click();
  await expect(
    page.getByRole("menuitem", { name: /^检查文件 0 / }),
  ).toBeVisible();
  await page.getByRole("menuitem", { name: /^检查文件 0 / }).click();
  const result = await page.evaluate(
    async ({ sessionId, directory }) => {
      const request = {
        id: "modera.file-manager.panel",
        sessionId,
        locale: "en",
        resource: JSON.stringify({ path: directory }),
      };
      const opened = await window.modera.plugins.hostPanelOpen(request);
      const listing = await window.modera.plugins.hostPanelCall(
        opened.token,
        "command",
        { id: "modera.file-manager.list", input: { path: "" } },
      );
      const items = await window.modera.plugins.hostPanelCall(
        opened.token,
        "items",
        {
          slot: "modera.file-manager.ui.file.menu",
          context: { relativePath: "same.txt" },
        },
      );
      const inspected = await window.modera.plugins.hostPanelCall(
        opened.token,
        "execute",
        items[0].ticket,
      );
      await window.modera.plugins.hostPanelCall(opened.token, "suspend");
      let rejected = false;
      try {
        await window.modera.plugins.hostPanelCall(opened.token, "command", {
          id: "modera.file-manager.read",
          input: { path: "same.txt" },
        });
      } catch {
        rejected = true;
      }
      await window.modera.plugins.hostPanelCall(opened.token, "close");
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
  const directoryLink = page.getByText(join(data, "second"), { exact: true });
  if (!(await directoryLink.isVisible())) {
    const group = page.locator(".tool-timeline > summary").first();
    if (await group.isVisible()) await group.click();
    if (!(await directoryLink.isVisible()))
      await page
        .locator(".mu-tool-execution-summary")
        .first()
        .evaluate((element) => element.click());
  }
  await directoryLink.evaluate((element) => element.click());
  await expect(panel().getByText("second", { exact: true })).toBeVisible();
  await panel().getByRole("button", { name: "same.txt", exact: true }).click();
  await expect(panel().locator(".cm-content")).toHaveText("B");
  const isolated = await app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((w) => w.getURL().startsWith("df-plugin-ui://")).length,
  );
  expect(isolated).toBe(0);
  await mkdir("artifacts/desktop/file-manager-host", { recursive: true });
  await page.screenshot({
    path: "artifacts/desktop/file-manager-host/host.png",
  });
  await page.evaluate(() =>
    window.modera.plugins.setEnabled("modera.file-manager", null, false),
  );
  await expect(page.locator("[data-host-plugin-panel]")).toHaveCount(0);
  await page.evaluate(async () => {
    const ticket = await window.modera.plugins.prepareEnable(
      "modera.file-manager",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "modera.file-manager",
      null,
      true,
      ticket.value.token,
    );
  });
  await expect(panel().getByText("second", { exact: true })).toBeVisible();
  console.log(
    "Host file manager: directory references, editing state, cross-plugin menu, suspension and no guest WebContents passed.",
  );
} catch (error) {
  console.error(hostLogs);
  if (app)
    console.error(await (await app.firstWindow()).locator("body").innerText());
  throw error;
} finally {
  await app?.close();
}
