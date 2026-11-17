import { _electron as electron, expect } from "@playwright/test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import {
  workbenchPage,
  nativeServiceCall,
  nativeContributionCall,
} from "./native-services.mjs";
import { resizeNativeWorkbench } from "./native-window.mjs";
const desktop = fileURLToPath(new URL("../../", import.meta.url)),
  dir = join(
    desktop,
    "artifacts/desktop",
    "remote-directory-tree-" + Date.now(),
  );
await mkdir(dir, { recursive: true });
const profile = join(dir, "profile-" + Date.now());
const config = join(dir, "default.yml");
await writeFile(
  config,
  (await readFile(join(desktop, "config/default.yml"), "utf8")).replace(
    "yomni.user-accounts: { enabled: true }",
    "yomni.user-accounts: { enabled: false }",
  ),
);
const bootstrap = join(dir, "bootstrap.mjs");
await writeFile(
  bootstrap,
  `import {app} from 'electron'; app.setPath('userData',${JSON.stringify(profile)}); await import(${JSON.stringify(pathToFileURL(join(desktop, "out/main/index.js")).href)});`,
);
const plugins = await prepareBundledPlugins();
const env = {
  ...process.env,
  YOMNI_DATA_DIR: profile,
  YOMNI_DEFAULT_CONFIG: config,
  YOMNI_PLUGINS_DIR: plugins,
  YOMNI_TRUSTED_CORE_PLUGINS_DIR: plugins,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_CONFIG;
delete env.YOMNI_DEV_BRIDGE_DIR;
const { Server } = (await import("ssh2")).default;
const { generateKeyPairSync } = await import("node:crypto");
const key = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const requests = [];
const directories = {
  "/": ["home", "etc", "var"],
  "/etc": ["outside-home"],
  "/home/test": [
    "project-a",
    "project-b",
    "unavailable",
    "空目录",
    "long-directory-name-for-tree-layout-check-with-many-characters",
  ],
  "/home/test/project-a": ["src", "docs"],
  "/home/test/project-a/src": ["nested"],
  "/home": ["test"],
};
let failedOnce = false;
const clients = new Set();
const attrs = { mode: 0o40755, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 };
const server = new Server({ hostKeys: [key] }, (client) => {
  clients.add(client);
  client.on("error", () => {});
  client.on("authentication", (ctx) => ctx.accept());
  client.on("ready", () =>
    client.on("session", (accept) => {
      const session = accept();
      session.on("sftp", (accept) => {
        const ftp = accept();
        const paths = new Map();
        let handle = 0;
        ftp.on("REALPATH", (id, path) =>
          ftp.name(id, [
            {
              filename: path === "." ? "/home/test" : path,
              longname: "",
              attrs,
            },
          ]),
        );
        ftp.on("STAT", (id) => ftp.attrs(id, attrs));
        ftp.on("LSTAT", (id) => ftp.attrs(id, attrs));
        ftp.on("OPENDIR", (id, path) => {
          if (path === "/missing") {
            ftp.status(id, 2);
            return;
          }
          if (path.endsWith("/unavailable") && !failedOnce) {
            failedOnce = true;
            ftp.status(id, 3);
            return;
          }
          const h = Buffer.from(String(++handle));
          paths.set(h.toString(), { path, read: false });
          requests.push(path);
          ftp.handle(id, h);
        });
        ftp.on("READDIR", (id, h) => {
          const entry = paths.get(h.toString());
          if (entry.read) ftp.status(id, 1);
          else {
            entry.read = true;
            const names = directories[entry.path] || [];
            if (names.length)
              ftp.name(
                id,
                names.map((filename) => ({ filename, longname: "", attrs })),
              );
            else ftp.status(id, 1);
          }
        });
        ftp.on("CLOSE", (id) => ftp.status(id, 0));
      });
    }),
  );
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const port = server.address().port;
let app, page;
let exitCode = 0;
const pageErrors = [];
try {
  app = await electron.launch({
    args: [bootstrap],
    env,
    cwd: desktop,
    timeout: 15000,
  });
  page = await workbenchPage(app);
  console.log("READY");
  await page.waitForTimeout(4000);
  console.log(await page.locator("body").innerText());
  await page.screenshot({ path: join(dir, "initial.png") });
  page.setDefaultTimeout(20000);
  const button = page
    .locator('.project-picker button[aria-haspopup="dialog"]')
    .first();
  await button.waitFor({ timeout: 15000 });
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await button.click();
  await page.getByRole("button", { name: "SSH", exact: false }).last().click();
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  const editor = page.locator(".ssh-connection-dialog");
  await editor.waitFor({ timeout: 30000 });
  await editor
    .getByRole("textbox", { name: "连接名称", exact: true })
    .fill("Local SSH");
  await editor
    .getByRole("textbox", { name: "服务器地址", exact: true })
    .fill("127.0.0.1");
  await editor.getByRole("spinbutton").fill(String(port));
  await editor
    .getByRole("textbox", { name: "用户名", exact: true })
    .fill("test");
  await editor.getByRole("button", { name: "保存连接", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  const trust = page.locator(".ssh-host-key-dialog");
  await trust.waitFor({ timeout: 10000 });
  console.log("TRUST", await trust.innerText());
  await trust.getByRole("button").last().click();
  const tree = page.locator(".ssh-directory-tree");
  await tree.locator("file-tree-container").waitFor({ timeout: 30000 });
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .waitFor();
  await expect(
    page.getByRole("button", { name: "上一级", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".project-folder-field input")).toHaveValue(
    "/home/test",
  );
  await expect(
    tree.locator('[data-item-path="文件系统/home/test/"]'),
  ).toHaveAttribute("aria-selected", "true");
  expect(requests.slice().sort()).toEqual(["/", "/home", "/home/test"].sort());
  await page.screenshot({ path: join(dir, "home-located.png") });
  await tree.locator('[data-item-path="文件系统/"]').click();
  await expect(page.locator(".project-folder-field input")).toHaveValue("/");
  await tree.locator('[data-item-path="文件系统/home/test/"]').click();
  await page
    .getByRole("button", { name: "选择项目图标和颜色", exact: true })
    .click();
  await page
    .locator(".yomni-appearance-picker")
    .getByRole("button", { name: "机器人", exact: true })
    .click();
  await page
    .locator(".yomni-appearance-picker")
    .getByRole("button", { name: "蓝紫色", exact: true })
    .click();
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(dir, "ssh-appearance-picker.png") });
  await page.keyboard.press("Escape");
  await expect(tree).toBeVisible();
  console.log("TREE", await tree.innerText());
  console.log("INITIAL READS", requests);
  expect(requests.filter((p) => p.includes("project-a"))).toHaveLength(0);
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .click();
  await expect(page.locator(".project-folder-field input")).toHaveValue(
    "/home/test/project-a",
  );
  await page.keyboard.press("ArrowRight");
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/src/"]')
    .first()
    .waitFor();
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/src/"]')
    .first()
    .click();
  await page.keyboard.press("ArrowRight");
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/src/nested/"]')
    .first()
    .waitFor();
  await expect(page.locator(".project-folder-field input")).toHaveValue(
    "/home/test/project-a/src",
  );
  await tree
    .locator('[data-item-path="文件系统/home/test/unavailable/"]')
    .first()
    .click();
  await page.keyboard.press("ArrowRight");
  await page.getByText(/连接操作未完成/).waitFor();
  await page.screenshot({ path: join(dir, "load-error.png") });
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText(/连接操作未完成/)).toHaveCount(0);
  // A path draft must not silently change the committed selection or import it.
  const pathInput = page.locator(".project-folder-field input");
  await pathInput.fill("/etc/outside-home");
  await expect(
    page.getByRole("button", { name: "添加项目", exact: true }).last(),
  ).toBeDisabled();
  await pathInput.press("Enter");
  const outside = tree.locator('[data-item-path="文件系统/etc/outside-home/"]');
  await expect(outside).toHaveAttribute("aria-selected", "true");
  await expect(pathInput).toHaveValue("/etc/outside-home");
  await page.screenshot({ path: join(dir, "outside-home-located.png") });
  // Failed direct navigation retains the previous tree and selection.
  await pathInput.fill("/missing");
  await pathInput.press("Enter");
  await page.getByText(/连接操作未完成/).waitFor();
  await expect(outside).toHaveAttribute("aria-selected", "true");
  await pathInput.fill("/home/test/project-a/src");
  await pathInput.press("Enter");
  await expect(pathInput).toHaveValue("/home/test/project-a/src");
  await expect(page.getByText(/连接操作未完成/)).toHaveCount(0);
  await expect(
    tree.locator('[data-item-path="文件系统/home/test/project-a/src/nested/"]'),
  ).toBeVisible();
  await expect(outside).toBeVisible(); // Existing expansion survives a jump.
  // Repeating Enter on a collapsed location reopens it, without a new SSH read.
  const src = tree.locator(
    '[data-item-path="文件系统/home/test/project-a/src/"]',
  );
  await src.click();
  await page.keyboard.press("ArrowLeft");
  const beforeLocate = requests.length;
  await pathInput.press("Enter");
  await expect(
    tree.locator('[data-item-path="文件系统/home/test/project-a/src/nested/"]'),
  ).toBeVisible();
  expect(requests.length).toBe(beforeLocate);
  const captures = [];
  for (const [mode, width, height] of [
    ["light", 1180, 820],
    ["dark", 800, 820],
    ["light", 800, 620],
  ]) {
    await nativeServiceCall(page, "appearance", "setMode", { mode });
    await resizeNativeWorkbench(app, page, width, height);
    await page.waitForTimeout(700);
    const target = join(
      dir,
      mode + "-" + width + "x" + height + "-expanded.png",
    );
    await page.screenshot({ path: target });
    captures.push(target);
  }
  await tree
    .locator('[data-item-path="文件系统/home/test/空目录/"]')
    .first()
    .click();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(500);
  await expect(page.locator(".project-folder-field input")).toHaveValue(
    "/home/test/空目录",
  );
  await page.screenshot({ path: join(dir, "empty-selected.png") });
  await tree.locator('[data-item-path="文件系统/home/test/"]').click();
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .waitFor();
  await expect(page.locator(".project-folder-field input")).toHaveValue(
    "/home/test",
  );
  await page
    .locator(".ssh-project-connection")
    .getByRole("button", { name: "新建连接", exact: true })
    .click();
  const second = page.locator(".ssh-connection-dialog");
  await second
    .getByRole("textbox", { name: "连接名称", exact: true })
    .fill("Alternate SSH");
  await second
    .getByRole("textbox", { name: "服务器地址", exact: true })
    .fill("127.0.0.1");
  await second.getByRole("spinbutton").fill(String(port));
  await second
    .getByRole("textbox", { name: "用户名", exact: true })
    .fill("test");
  await second.getByRole("button", { name: "保存连接", exact: true }).click();
  await second.waitFor({ state: "hidden" });
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .waitFor();
  await expect(
    tree.locator('[data-item-path="文件系统/home/test/project-a/src/"]'),
  ).toHaveCount(0);
  await page.locator(".ssh-project-connection").getByRole("combobox").click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(dir, "connection-menu.png") });
  await page.getByRole("option", { name: "Local SSH", exact: true }).click();
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .waitFor();
  await expect(tree).toHaveAttribute("aria-busy", "false");
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(dir, "connection-switch-reset.png") });
  await tree
    .locator('[data-item-path="文件系统/home/test/project-b/"]')
    .first()
    .click();
  await page
    .getByRole("button", { name: "添加项目", exact: true })
    .last()
    .click();
  await page.locator(".project-create-dialog").waitFor({ state: "hidden" });
  await button.click();
  await page.getByRole("button", { name: "SSH", exact: false }).last().click();
  await page.locator(".ssh-project-connection").getByRole("combobox").click();
  await page.getByRole("option", { name: "Local SSH", exact: true }).click();
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .waitFor();
  await expect(
    tree
      .locator('[data-item-path="文件系统/home/test/project-a/src/nested/"]')
      .first(),
  ).toHaveCount(0);
  await tree
    .locator('[data-item-path="文件系统/home/test/project-a/"]')
    .first()
    .click();
  await page
    .getByRole("button", { name: "添加项目", exact: true })
    .last()
    .click();
  await page.locator(".project-create-dialog").waitFor({ state: "hidden" });
  await button.click();
  await page.getByRole("button", { name: "SSH", exact: false }).last().click();
  await page.locator(".ssh-project-connection").getByRole("combobox").click();
  await page.getByRole("option", { name: "Local SSH", exact: true }).click();
  await expect(tree).toHaveAttribute("aria-busy", "false");
  await page.locator(".project-folder-field input").press("Escape");
  await page.locator(".project-create-dialog").waitFor({ state: "hidden" });
  const projects = (
    await nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "projects",
      "snapshot",
    )
  ).snapshot.items;
  expect(
    projects.find((project) => project.name === "project-b").appearance,
  ).toEqual({ icon: "bot", color: "violet" });
  await writeFile(
    join(dir, "result.json"),
    JSON.stringify({ requests, captures, pageErrors }, null, 2),
  );
  expect(pageErrors).toEqual([]);
  console.log("TREE UI PASS");
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (page) {
    console.log(await page.locator("body").innerText());
    await page.screenshot({ path: join(dir, "failure.png") });
  }
} finally {
  for (const client of clients) client.end();
  server.close();
  if (app) {
    await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
  process.exit(exitCode);
}
