import { _electron as electron, expect } from "@playwright/test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ssh2 from "ssh2";
import assert from "node:assert/strict";

const data = await mkdtemp(join(tmpdir(), "modera-ssh-ui-"));
const { Server } = ssh2;
await mkdir(join(data, "plugins"));
const artifacts = resolve("artifacts/desktop/ssh");
await mkdir(artifacts, { recursive: true });
const password = randomUUID();
const key = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const clients = new Set();
const server = new Server({ hostKeys: [key] }, (client) => {
  clients.add(client);
  client.on("error", () => {});
  client.on("authentication", (request) =>
    request.method === "password" && request.password === password
      ? request.accept()
      : request.reject(),
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const env = {
  ...process.env,
  MODERA_TEST_DATA: data,
  MODERA_PLUGINS_DIR: join(data, "plugins"),
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    args: [resolve("core/tests/desktop/bootstrap.mjs")],
    env,
  });
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page
    .getByRole("button", { name: "添加项目…", exact: true })
    .first()
    .click();
  await page
    .getByRole("menuitem", { name: "SSH 远程连接", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "SSH 远程连接" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("连接名称", { exact: true }).fill("Linux 开发服务器");
  await dialog.getByLabel("服务器地址", { exact: true }).fill("127.0.0.1");
  await dialog.getByLabel("端口", { exact: true }).fill(String(port));
  await dialog.getByLabel("用户名", { exact: true }).fill("developer");
  await dialog.getByRole("combobox").selectOption("password");
  await dialog.getByLabel("密码", { exact: true }).fill(password);
  await dialog.getByLabel("加密保存凭据", { exact: true }).check();
  await dialog.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("连接已保存");
  await dialog.getByRole("button", { name: "连接", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("已连接");
  await expect(dialog.getByLabel("密码", { exact: true })).toHaveValue("");
  const profiles = await page.evaluate(() => window.modera.ssh.list());
  assert.equal(profiles[0].hasSavedSecret, true);
  assert.equal(profiles[0].status, "connected");
  assert.ok(!JSON.stringify(profiles).includes(password));
  assert.ok(
    !(await readFile(join(data, "ssh-connections.json"), "utf8")).includes(
      password,
    ),
  );
  await page.screenshot({ path: join(artifacts, "ssh-connections.png") });
  await dialog.getByRole("button", { name: "断开", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.modera.ssh.list())[0].status),
    )
    .toBe("disconnected");
  await dialog.getByRole("button", { name: "连接", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("已连接");
  await dialog.getByRole("button", { name: "删除连接", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.modera.ssh.list()).length),
    )
    .toBe(0);
  console.log(
    "SSH UI passed: save, encrypted credentials, connect, disconnect, reconnect and delete.",
  );
} finally {
  await app?.close();
  for (const client of clients) client.end();
  await new Promise((resolve) => server.close(resolve));
  await rm(data, { recursive: true, force: true });
}
