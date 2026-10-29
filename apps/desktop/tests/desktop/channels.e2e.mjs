import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { createTestRenderer } from "./dev-renderer.mjs";

const desktop = resolve(import.meta.dirname, "../..");
process.chdir(desktop);
const require = createRequire(join(desktop, "package.json"));
const profile = await mkdtemp(join(tmpdir(), "pal-builtin-channels-desktop-"));
const artifacts = join(desktop, "artifacts/channels");
await mkdir(artifacts, { recursive: true });
const keepOpen = process.env.PAL_CHANNELS_KEEP_OPEN === "1";
const renderer = await createTestRenderer(profile);
const bundled = await prepareBundledPlugins(
  ["pal.channels", "pal.default-agent", "pal.interaction"],
  join(profile, "bundled-plugins"),
);
const secret = "isolated-mqtt-password-never-in-frontend";
const username = "channels-test";
const password = "isolated-channels-test-123";
const subscriptions = new Map();
const sockets = new Set();
const outbound = [];
let mqttConnections = 0;
let modelRequests = 0;
let app,
  page,
  passed = false,
  releaseKeep;
const consoleErrors = [];
const mainOutput = [];

function mqttPacket(command, payload) {
  let length = payload.length;
  const remaining = [];
  do {
    const byte = length % 128;
    length = Math.floor(length / 128);
    remaining.push(byte | (length ? 128 : 0));
  } while (length);
  return Buffer.concat([Buffer.from([command, ...remaining]), payload]);
}

const broker = createTcpServer((socket) => {
  mqttConnections++;
  sockets.add(socket);
  socket.on("error", () => {});
  socket.on("close", () => {
    sockets.delete(socket);
    subscriptions.delete(socket);
  });
  let buffered = Buffer.alloc(0);
  socket.on("data", (incoming) => {
    buffered = Buffer.concat([buffered, incoming]);
    while (buffered.length >= 2) {
      let size = 0,
        multiplier = 1,
        position = 1,
        digit;
      do {
        if (position >= buffered.length) return;
        digit = buffered[position++];
        size += (digit & 127) * multiplier;
        multiplier *= 128;
        if (position > 5) {
          socket.destroy();
          return;
        }
      } while (digit & 128);
      if (buffered.length < position + size) return;
      const header = buffered[0],
        type = header >> 4;
      const payload = buffered.subarray(position, position + size);
      buffered = buffered.subarray(position + size);
      if (type === 1) socket.write(Buffer.from([0x20, 2, 0, 0]));
      else if (type === 8) {
        const topics = [];
        for (let index = 2; index + 2 < payload.length; ) {
          const length = payload.readUInt16BE(index);
          index += 2;
          topics.push(payload.subarray(index, index + length).toString());
          index += length + 1;
        }
        subscriptions.set(socket, topics);
        socket.write(
          mqttPacket(
            0x90,
            Buffer.from([payload[0], payload[1], ...topics.map(() => 0)]),
          ),
        );
      } else if (type === 3) {
        const length = payload.readUInt16BE(0);
        const qos = (header >> 1) & 3;
        const offset = 2 + length + (qos ? 2 : 0);
        outbound.push({
          topic: payload.subarray(2, 2 + length).toString(),
          text: payload.subarray(offset).toString(),
        });
        if (qos === 1)
          socket.write(
            Buffer.from([0x40, 2, payload[2 + length], payload[3 + length]]),
          );
      } else if (type === 12) socket.write(Buffer.from([0xd0, 0]));
      else if (type === 14) socket.end();
    }
  });
});
await new Promise((resolve) => broker.listen(0, "127.0.0.1", resolve));

function incoming(id, text) {
  const topic = Buffer.from("devices/robot/in");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(topic.length);
  const packet = mqttPacket(
    0x30,
    Buffer.concat([length, topic, Buffer.from(JSON.stringify({ id, text }))]),
  );
  for (const [socket, topics] of subscriptions)
    if (topics.includes("devices/+/in") && !socket.destroyed)
      socket.write(packet);
}

const model = createHttpServer(async (request, response) => {
  if (request.url === "/fixture/stop") {
    response.end("Stopping isolated fixture.");
    releaseKeep?.();
    return;
  }
  if (request.url === "/fixture/send") {
    incoming(
      `native-${Date.now()}`,
      "Reply with a short channel acceptance message.",
    );
    response.end("Sent to isolated MQTT channel.");
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  if (request.url?.endsWith("/chat/completions")) {
    modelRequests++;
    const input = JSON.parse(body || "{}");
    assert(
      Array.isArray(input.messages),
      "Ordinary model request contains the conversation",
    );
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content: `Channels desktop execution completed (${modelRequests}).` }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } else {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "channels-test" }] }));
  }
});
await new Promise((resolve) => model.listen(0, "127.0.0.1", resolve));
const modelPort = model.address().port;
const brokerPort = broker.address().port;

async function closeApp() {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app?.close().catch(() => {});
  app = undefined;
  page = undefined;
}

async function launch() {
  app = await electron.launch({
    executablePath: require("electron"),
    cwd: desktop,
    args: ["--disable-gpu", join(desktop, "tests/desktop/bootstrap.mjs")],
    env: {
      ...process.env,
      PAL_TEST_DATA: profile,
      PAL_DATA_DIR: profile,
      PAL_PLUGINS_DIR: bundled,
      PAL_TRUSTED_CORE_PLUGINS_DIR: bundled,
      ELECTRON_RENDERER_URL: renderer?.resolvedUrls.local[0] ?? "",
    },
  });
  for (const stream of [app.process().stdout, app.process().stderr]) {
    stream?.on("data", (chunk) => {
      mainOutput.push(chunk.toString().replaceAll(secret, "<fixture secret>"));
      if (mainOutput.length > 100) mainOutput.shift();
    });
  }
  page = await app.firstWindow();
  await page.waitForFunction(() => !!window.pal);
  const session = await page.evaluate(() => window.pal.userAccounts.session());
  if (session.setupRequired)
    await page.evaluate(
      ({ username, password }) =>
        window.pal.userAccounts.setup({
          username,
          displayName: "Channels test",
          password,
        }),
      { username, password },
    );
  else if (!session.user)
    await page.evaluate(
      ({ username, password }) =>
        window.pal.userAccounts.login(username, password),
      { username, password },
    );
  await expect
    .poll(
      async () => {
        for (const candidate of app.windows())
          if (
            await candidate
              .locator(".workspace")
              .isVisible()
              .catch(() => false)
          ) {
            page = candidate;
            return true;
          }
        return false;
      },
      { timeout: 45000 },
    )
    .toBe(true);
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  });
  if (process.env.PAL_CHANNELS_DEBUG_NETWORK === "1") {
    const diagnostic = await app.evaluate(
      async (_, { port, entry }) => {
        const net = process.getBuiltinModule("node:net");
        const createRequire =
          process.getBuiltinModule("node:module").createRequire;
        const nativeRequire = createRequire(
          process.getBuiltinModule("node:fs").realpathSync(entry),
        );
        const result = await new Promise((resolve) => {
          const socket = net.createConnection({ host: "127.0.0.1", port });
          const timeout = setTimeout(() => {
            socket.destroy();
            resolve("timeout");
          }, 5000);
          socket.once("connect", () => {
            clearTimeout(timeout);
            socket.destroy();
            resolve("connected");
          });
          socket.once("error", (error) => {
            clearTimeout(timeout);
            resolve(error.code || error.message);
          });
        });
        return {
          directTcp: result,
          type: process.type,
          electron: process.versions.electron,
          window: typeof window,
          navigator: typeof navigator,
          mqtt: nativeRequire.resolve("mqtt"),
        };
      },
      { port: brokerPort, entry: join(bundled, "channels/package.json") },
    );
    console.log("ACTUAL_ELECTRON_NETWORK", JSON.stringify(diagnostic));
    await app.evaluate(() => {
      const net = process.getBuiltinModule("node:net");
      const original = net.createConnection;
      net.createConnection = function (options, ...args) {
        console.warn(
          "Channels fixture net connection",
          typeof options === "object"
            ? JSON.stringify({ host: options.host, port: options.port })
            : options,
        );
        return original.call(this, options, ...args);
      };
    });
  }
}

const state = () =>
  page.evaluate(() =>
    window.pal.plugins.uiRequest({
      id: "pal.channels.workbench",
      projectId: "default",
      sessionId: "",
      locale: "zh-CN",
    }),
  );
async function open() {
  await page
    .getByRole("navigation", { name: "工作台导航" })
    .getByRole("button", { name: "通道", exact: true })
    .click();
  await expect(
    page.locator("[data-host-plugin-panel] .channels-page"),
  ).toBeVisible();
}
async function capture(name) {
  await page.mouse.move(60, 42);
  await page.waitForTimeout(450);
  await page.screenshot({
    path: join(artifacts, `${name}.png`),
    animations: "disabled",
  });
}
async function assertMasked() {
  assert(
    !JSON.stringify(await state()).includes(secret),
    "Workbench snapshot masks persisted credentials",
  );
  assert(
    !(await page.content()).includes(secret),
    "Persisted credentials do not reach the DOM",
  );
}

try {
  await launch();
  await page.evaluate(
    (baseUrl) =>
      window.pal.models.saveProfile({
        name: "Channels fixture",
        protocol: "openai-chat",
        baseUrl,
        models: ["channels-test"],
        defaultModel: "channels-test",
      }),
    `http://127.0.0.1:${modelPort}/v1`,
  );
  const enabled = await page.evaluate(async () => {
    const ticket = await window.pal.plugins.prepareEnable(
      "pal.default-agent",
      null,
      true,
    );
    return ticket.ok
      ? window.pal.plugins.setEnabled(
          "pal.default-agent",
          null,
          true,
          ticket.value.token,
        )
      : ticket;
  });
  assert(enabled.ok, JSON.stringify(enabled));
  const inventory = await page.evaluate(() =>
    window.pal.plugins.list("default"),
  );
  const channels = inventory.plugins.find(
    (plugin) => plugin.manifest.id === "pal.channels",
  );
  assert(channels, "Bundled channels plugin is installed");
  assert.equal(channels.origin, "bundled");
  assert.equal(channels.granted, true);
  assert.equal(channels.enabled, true);
  assert.equal(
    channels.state,
    "active",
    JSON.stringify({ state: channels.state, error: channels.error }),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  assert.equal((await state()).data.catalog.length, 10);
  const emptyState = page.locator(".channels-grid > .mu-collection-state");
  const assertEmptyState = async () => {
    await expect(emptyState).toHaveClass(/mu-collection-state-outlined/);
    await expect(emptyState.locator(".mu-collection-state-icon")).toBeVisible();
    const button = emptyState.getByRole("button", {
      name: "添加通道",
      exact: true,
    });
    await expect(button).toBeVisible();
    const bounds = await button.boundingBox();
    assert(
      bounds && bounds.height >= 24 && bounds.height <= 36,
      "The empty-state action retains the standard compact button height",
    );
  };
  await assertEmptyState();
  await capture("desktop-empty-light");
  for (const [mode, width, height, name] of [
    ["dark", 1400, 900, "desktop-empty-dark"],
    ["dark", 760, 820, "desktop-empty-dark-narrow"],
    ["light", 760, 820, "desktop-empty-light-narrow"],
    ["light", 1400, 900, undefined],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) =>
        BrowserWindow.getAllWindows()
          .find((window) => window.isVisible())
          ?.setSize(size.width, size.height),
      { width, height },
    );
    await page.evaluate(
      (mode) => localStorage.setItem("pal.theme", JSON.stringify({ mode })),
      mode,
    );
    await page.reload();
    await expect(page.locator(".workspace")).toBeVisible();
    await open();
    await expect(page.locator(".channels-scope").first()).toHaveAttribute(
      "data-theme",
      mode,
    );
    await assertEmptyState();
    if (name) await capture(name);
  }
  await emptyState
    .getByRole("button", { name: "添加通道", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "添加通道" })).toBeVisible();
  await page.getByRole("combobox", { name: "通道", exact: true }).click();
  await expect(
    page.getByRole("listbox").locator("[data-channel-kind]"),
  ).toHaveCount(10);
  await capture("desktop-channel-icons-select-light");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /所有通道/ }).click();
  await expect(page.locator(".channels-grid .mu-catalog-card")).toHaveCount(10);
  const channelKinds = await page
    .locator(".channels-grid [data-channel-kind]")
    .evaluateAll((icons) =>
      icons.map((icon) => icon.getAttribute("data-channel-kind")),
    );
  assert.equal(
    new Set(channelKinds).size,
    10,
    "Every channel has its own brand icon",
  );
  await capture("desktop-catalog-light");
  await page.getByRole("button", { name: "Discord", exact: true }).click();
  const discordEditor = page.getByRole("dialog", {
    name: "添加通道",
    exact: true,
  });
  await expect(
    discordEditor.getByRole("switch", { name: "允许所有频道", exact: true }),
  ).toBeChecked();
  await discordEditor
    .getByLabel("机器人令牌", { exact: true })
    .fill("discord-fixture-token");
  await discordEditor
    .getByRole("switch", { name: "启用", exact: true })
    .click();
  await capture("desktop-discord-defaults-light");
  await discordEditor
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await state()).data.accounts[0].fields.allow_all_channels,
    true,
  );
  await page.getByRole("button", { name: "编辑 Discord", exact: true }).click();
  const discordEdit = page.getByRole("dialog", {
    name: "编辑通道",
    exact: true,
  });
  const discordAll = discordEdit.getByRole("switch", {
    name: "允许所有频道",
    exact: true,
  });
  await expect(discordAll).toBeChecked();
  await discordAll.click();
  await discordEdit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await state()).data.accounts[0].fields.allow_all_channels,
    false,
  );
  await page.getByRole("button", { name: "编辑 Discord", exact: true }).click();
  await expect(
    page.getByRole("switch", { name: "允许所有频道", exact: true }),
  ).not.toBeChecked();
  await capture("desktop-discord-restricted-light");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Discord", exact: true }).click();
  await page.getByRole("button", { name: "通道操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "移除通道", exact: true }).click();
  await page
    .getByRole("dialog", { name: "移除通道", exact: true })
    .getByRole("button", { name: "移除", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal((await state()).data.accounts.length, 0);
  await page.getByRole("tab", { name: /所有通道/ }).click();
  await page.getByRole("button", { name: "MQTT", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "添加通道" })).toBeVisible();
  await page.getByLabel("名称", { exact: true }).fill("MQTT 桌面验收");
  await page.getByLabel("服务器地址", { exact: true }).fill("127.0.0.1");
  await page.getByLabel("端口", { exact: true }).fill(String(brokerPort));
  await expect(page.getByLabel("端口", { exact: true })).toHaveValue(
    String(brokerPort),
  );
  await page.getByLabel("传输协议", { exact: true }).fill("mqtt");
  await page.getByLabel("服务质量", { exact: true }).fill("0");
  await page.getByLabel("密码", { exact: true }).fill(secret);
  await page.getByLabel("用户名", { exact: true }).fill("channels-fixture");
  await page.getByRole("switch", { name: "启用 TLS", exact: true }).click();
  await page.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(page.getByText("连接验证成功。", { exact: true })).toBeVisible({
    timeout: 25000,
  });
  await capture("desktop-editor-light");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  let snapshot = await state();
  assert.equal(snapshot.data.accounts.length, 1);
  const accountId = snapshot.data.accounts[0].id;
  await expect
    .poll(async () => (await state()).data.statuses[accountId]?.state, {
      timeout: 30000,
    })
    .toBe("connected");
  await assertMasked();
  await capture("desktop-list-light");
  await page
    .getByRole("button", { name: "编辑 MQTT 桌面验收", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "编辑通道", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
  await page.getByLabel("名称", { exact: true }).fill("MQTT 已修改");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(
    (await state()).data.accounts[0].id,
    accountId,
    "Editing updates the saved account",
  );
  await page
    .getByRole("button", { name: "编辑 MQTT 已修改", exact: true })
    .click();
  await expect(page.getByLabel("名称", { exact: true })).toHaveValue(
    "MQTT 已修改",
  );
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
  await capture("desktop-edit-reopened-light");
  await page.getByLabel("名称", { exact: true }).fill("MQTT 桌面验收");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await assertMasked();
  await expect.poll(() => subscriptions.size).toBe(1);
  incoming(
    "desktop-message-1",
    "Reply with a short channel acceptance message.",
  );
  await expect
    .poll(
      () =>
        outbound.some(
          (item) =>
            item.topic === "devices/robot/out" &&
            item.text.includes("Channels desktop execution completed (1)."),
        ),
      { timeout: 45000 },
    )
    .toBe(true);
  await expect
    .poll(async () => (await state()).data.routes[0]?.lastOutcome, {
      timeout: 30000,
    })
    .toBe("completed");
  assert.equal(modelRequests, 1);
  const route = (await state()).data.routes[0];
  assert(route.sessionId);
  incoming(
    "desktop-message-1",
    "Duplicate transport retry must not run again.",
  );
  await page.waitForTimeout(900);
  assert.equal(
    modelRequests,
    1,
    "Duplicate platform message has one model run",
  );
  assert.equal(
    outbound.filter((item) =>
      item.text.includes("Channels desktop execution completed"),
    ).length,
    1,
  );
  await page
    .getByRole("button", { name: "MQTT 桌面验收", exact: true })
    .click();
  await capture("desktop-detail-light");
  await page.getByRole("button", { name: "通道操作", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "重新连接", exact: true }),
  ).toBeVisible();
  await capture("desktop-menu-light");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("menuitem", { name: "重新连接", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "编辑通道", exact: true }).click();
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
  await page.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(page.getByText("连接验证成功。", { exact: true })).toBeVisible({
    timeout: 25000,
  });
  await capture("desktop-editor-masked-light");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "打开对话", exact: true }).click();
  await expect(
    page.getByText("Channels desktop execution completed (1).", {
      exact: true,
    }),
  ).toBeVisible();
  await capture("desktop-conversation-light");
  await open();
  // Restart the real app against the same isolated profile, not just its renderer.
  await closeApp();
  await launch();
  await open();
  await expect
    .poll(async () => (await state()).data.statuses[accountId]?.state, {
      timeout: 30000,
    })
    .toBe("connected");
  snapshot = await state();
  assert.equal(snapshot.data.routes.length, 1);
  assert.equal(snapshot.data.routes[0].sessionId, route.sessionId);
  await assertMasked();
  incoming(
    "desktop-message-1",
    "Duplicate after process restart must still not run.",
  );
  await page.waitForTimeout(900);
  assert.equal(modelRequests, 1, "Persisted dedupe survives process restart");
  incoming("desktop-message-2", "Reply again in the same conversation.");
  await expect
    .poll(
      () =>
        outbound.some((item) =>
          item.text.includes("Channels desktop execution completed (2)."),
        ),
      { timeout: 45000 },
    )
    .toBe(true);
  assert.equal((await state()).data.routes.length, 1);
  assert.equal((await state()).data.routes[0].sessionId, route.sessionId);
  await page.evaluate(() =>
    localStorage.setItem("pal.theme", JSON.stringify({ mode: "dark" })),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await expect(page.locator(".channels-scope").first()).toHaveAttribute(
    "data-theme",
    "dark",
  );
  await capture("desktop-list-dark");
  await page
    .getByRole("button", { name: "MQTT 桌面验收", exact: true })
    .click();
  await capture("desktop-detail-dark");
  await page.getByRole("button", { name: "通道操作", exact: true }).click();
  await capture("desktop-menu-dark");
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.setSize(760, 820),
  );
  await page.waitForFunction(() => innerWidth <= 800);
  await capture("desktop-detail-dark-narrow");
  const overflow = await page.locator(".channels-page").evaluate((root) => {
    const bounds = root.getBoundingClientRect();
    return [
      ...root.querySelectorAll(
        ".channels-detail-heading,.channels-metadata,.channels-conversations",
      ),
    ].some(
      (element) => element.getBoundingClientRect().right > bounds.right + 1,
    );
  });
  assert.equal(overflow, false, "Details fit the narrow real workspace");
  await page
    .locator(".channels-detail")
    .getByRole("button", { name: "返回", exact: true })
    .click();
  await capture("desktop-list-dark-narrow");
  const editSaved = page.getByRole("button", {
    name: "编辑 MQTT 桌面验收",
    exact: true,
  });
  await expect(editSaved).toBeVisible();
  await editSaved.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "编辑通道", exact: true }),
  ).toBeVisible();
  await capture("desktop-edit-reopened-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /所有通道/ }).click();
  await expect(page.locator(".channels-grid .mu-catalog-card")).toHaveCount(10);
  await capture("desktop-catalog-dark-narrow");
  await page.getByRole("button", { name: "MQTT", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("desktop-editor-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /连接/ }).click();
  await page.evaluate(() =>
    localStorage.setItem("pal.theme", JSON.stringify({ mode: "light" })),
  );
  await page.reload();
  await expect(page.locator(".workspace")).toBeVisible();
  await open();
  await capture("desktop-list-light-narrow");
  assert.deepEqual(
    consoleErrors,
    [],
    "Real renderer has no uncaught page errors",
  );
  passed = true;
  const evidence = {
    passed,
    modelRequests,
    mqttConnections,
    mqttReplies: outbound.length,
    accountId,
    sessionId: route.sessionId,
    profile,
    artifacts,
    fixturePid: process.pid,
    electronPid: app.process().pid,
    modelPort,
    brokerPort,
    stopUrl: `http://127.0.0.1:${modelPort}/fixture/stop`,
    sendUrl: `http://127.0.0.1:${modelPort}/fixture/send`,
  };
  await writeFile(
    join(artifacts, "desktop-result.json"),
    JSON.stringify(evidence, null, 2),
  );
  console.log(
    "PASS: bundled channels/default agent, real MQTT -> PAL session -> local model -> MQTT reply, durable dedupe/route across Electron restart, masked credentials, all 10 channel entries, list/detail/menu/dialog, dark/light/narrow, keyboard Enter/Escape.",
  );
  console.log(JSON.stringify(evidence));
} catch (error) {
  await page
    ?.screenshot({ path: join(artifacts, "desktop-failure.png") })
    .catch(() => {});
  console.error("Isolated channels profile:", profile);
  console.error(
    "Fixture progress:",
    JSON.stringify({
      brokerPort,
      mqttConnections,
      subscriptions: subscriptions.size,
      modelRequests,
      outbound,
    }),
  );
  console.error("Main output:", mainOutput.join("").slice(-10000));
  console.error(
    "Plugin/project diagnostic:",
    JSON.stringify(
      await page
        ?.evaluate(async () => {
          const result = await window.pal.plugins.list("default");
          return {
            projects: await window.pal.projects.list(),
            plugins: result.plugins.map((item) => ({
              id: item.manifest.id,
              state: item.state,
              error: item.error,
              enabled: item.enabled,
              granted: item.granted,
            })),
            errors: result.errors,
          };
        })
        .catch((error) => ({ error: String(error) })),
    ),
  );
  console.error(
    "Workbench diagnostic:",
    JSON.stringify(
      await state()
        .then((view) => ({
          catalog: view.data.catalog.length,
          accounts: view.data.accounts.map((account) => ({
            id: account.id,
            kind: account.kind,
            enabled: account.enabled,
          })),
          statuses: view.data.statuses,
          routes: view.data.routes,
          probe: view.data.probe,
        }))
        .catch((error) => ({ error: String(error) })),
    ),
  );
  throw error;
} finally {
  if (passed && keepOpen) {
    console.log(
      "KEEP_OPEN: isolated app, model and MQTT broker remain running for native acceptance; request fixture stopUrl when finished.",
    );
    await new Promise((resolve) => {
      releaseKeep = resolve;
    });
  }
  await closeApp();
  await renderer?.close();
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => broker.close(resolve));
  model.closeAllConnections();
  await new Promise((resolve) => model.close(resolve));
  const checked = relative(resolve(tmpdir()), resolve(profile));
  if (!checked || checked.startsWith("..") || isAbsolute(checked))
    throw new Error("Unexpected channels fixture directory");
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
