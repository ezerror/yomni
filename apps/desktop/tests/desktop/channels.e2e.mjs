import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, relative, isAbsolute } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import { prepareBundledPlugins } from "../../../../tools/bundled-plugins.mjs";
import { createTestRenderer } from "./dev-renderer.mjs";

const desktop = resolve(import.meta.dirname, "../..");
process.chdir(desktop);
const require = createRequire(join(desktop, "package.json"));
const profile = await mkdtemp(join(tmpdir(), "yomni-builtin-channels-desktop-"));
const artifacts = join(desktop, "artifacts/channels");
await mkdir(artifacts, { recursive: true });
const keepOpen =
  (process.env.YOMNI_CHANNELS_KEEP_OPEN ??
    process.env.YOMNI_CHANNELS_KEEP_OPEN) === "1";
const renderer = await createTestRenderer(profile);
const bundled = await prepareBundledPlugins(
  ["yomni.channels", "yomni.default-agent", "yomni.interaction"],
  join(profile, "bundled-plugins"),
);
const channelsArchive = JSON.parse(
  await readFile(join(desktop, "plugin-packages/lock.json"), "utf8"),
).plugins.find((plugin) => plugin.id === "yomni.channels");
const evidenceRun = `${channelsArchive.generation.slice(0, 12)}-${new Date()
  .toISOString()
  .replace(/[^0-9TZ]/g, "")}-${basename(profile).slice(-6)}`;
async function writeProxyEvidence(status, evidence) {
  const body = JSON.stringify(evidence, null, 2);
  // Keep an immutable run record before updating the convenience latest file.
  // A failed GREEN attempt must never replace an earlier package's RED proof.
  await writeFile(
    join(artifacts, `proxy-credentials-${evidenceRun}-${status}-result.json`),
    body,
    { flag: "wx" },
  );
  await writeFile(
    join(artifacts, `proxy-credentials-${status}-result.json`),
    body,
  );
}
const secret = "isolated-mqtt-password-never-in-frontend";
const username = "channels-test";
const password = "isolated-channels-test-123";
const subscriptions = new Map();
const sockets = new Set();
const outbound = [];
const sessions = new Map();
const connections = [];
const subscriptionPackets = [];
const pubacks = [];
const publications = [];
const qos1Evidence = { started: false, assertions: {}, stages: {} };
const persistenceEvidence = { started: false, assertions: {}, stages: {} };
const proxyEvidence = { started: false, assertions: {}, stages: {} };
const proxyRequests = [];
const proxySockets = new Set();
let armedOfflinePublication;
let publicationSequence = 0;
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

function mqttString(payload, offset = 0) {
  const length = payload.readUInt16BE(offset);
  return {
    value: payload.subarray(offset + 2, offset + 2 + length).toString(),
    offset: offset + 2 + length,
  };
}

function sendQos1(session, publication, duplicate) {
  assert(
    session.socket && !session.socket.destroyed,
    "A live MQTT session receives the publication",
  );
  const topic = Buffer.from(publication.topic);
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(topic.length);
  const packetId = Buffer.alloc(2);
  packetId.writeUInt16BE(publication.packetId);
  publications.push({
    clientId: session.clientId,
    connectionNumber: session.connectionNumber,
    packetId: publication.packetId,
    sequence: publication.sequence,
    duplicate,
    text: publication.text,
    beforeResubscribe: session.connectionSubscriptions === 0,
  });
  publication.transmissions++;
  return mqttPacket(
    duplicate ? 0x3a : 0x32,
    Buffer.concat([
      prefix,
      topic,
      packetId,
      Buffer.from(JSON.stringify({ text: publication.text })),
    ]),
  );
}

function queueQos1(session, packetId, text) {
  assert(
    !session.pending.has(packetId),
    "The server may reuse a QoS 1 identifier only after its previous PUBACK",
  );
  const publication = {
    packetId,
    text,
    topic: "devices/robot/in",
    sequence: ++publicationSequence,
    transmissions: 0,
  };
  session.pending.set(packetId, publication);
  return publication;
}

function activePersistentSession() {
  const active = [...sessions.values()].filter(
    (session) =>
      !session.clean &&
      session.socket &&
      !session.socket.destroyed &&
      session.topics.get("devices/+/in") === 1,
  );
  assert.equal(
    active.length,
    1,
    "Exactly one persistent session has the QoS 1 subscription",
  );
  return active[0];
}

function disconnected(session, socket, reason) {
  if (session.socket !== socket) return;
  session.socket = undefined;
  subscriptions.delete(socket);
  if (armedOfflinePublication?.session === session) {
    const armed = armedOfflinePublication;
    armedOfflinePublication = undefined;
    assert.equal(session.clean, false);
    assert.equal(session.topics.get("devices/+/in"), 1);
    const publication = queueQos1(session, armed.packetId, armed.text);
    Object.assign(persistenceEvidence.stages[armed.stage], {
      offlinePublication: {
        sequence: publication.sequence,
        packetId: publication.packetId,
        text: publication.text,
        disconnectReason: reason,
        queuedWhileDisconnected: !session.socket,
        retainedSubscriptions: [...session.topics],
      },
    });
  }
  if (session.clean && sessions.get(session.clientId) === session)
    sessions.delete(session.clientId);
}

const broker = createTcpServer((socket) => {
  const connectionNumber = ++mqttConnections;
  sockets.add(socket);
  socket.on("error", () => {});
  let connection;
  socket.on("close", () => {
    sockets.delete(socket);
    subscriptions.delete(socket);
    if (connection) disconnected(connection.session, socket, "socket-close");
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
      if (type === 1) {
        const protocol = mqttString(payload);
        assert.equal(protocol.value, "MQTT");
        assert.equal(payload[protocol.offset], 4, "Fixture uses MQTT 3.1.1");
        const flags = payload[protocol.offset + 1];
        const clean = Boolean(flags & 2);
        const clientId = mqttString(payload, protocol.offset + 4).value;
        const previous = sessions.get(clientId);
        const sessionPresent = !clean && Boolean(previous);
        const session = sessionPresent
          ? previous
          : { clientId, topics: new Map(), pending: new Map() };
        if (previous?.socket && previous.socket !== socket) {
          const previousSocket = previous.socket;
          disconnected(previous, previousSocket, "session-takeover");
          previousSocket.destroy();
        }
        session.clean = clean;
        session.socket = socket;
        session.connectionNumber = connectionNumber;
        session.connectionSubscriptions = 0;
        sessions.set(clientId, session);
        connection = {
          clientId,
          clean,
          sessionPresent,
          session,
          number: connectionNumber,
        };
        connections.push({
          clientId,
          clean,
          sessionPresent,
          number: connectionNumber,
          restoredSubscriptions: [...session.topics],
          queuedPublications: [...session.pending.values()].map(
            (publication) => publication.sequence,
          ),
        });
        if (session.topics.size)
          subscriptions.set(socket, [...session.topics.keys()]);
        socket.write(Buffer.from([0x20, 2, sessionPresent ? 1 : 0, 0]));
        // Deliver from the broker's retained subscription before any client
        // SUBSCRIBE. An offline publication has never been sent (DUP=0), while
        // an unacknowledged or lost initial transmission resumes with DUP=1.
        if (sessionPresent && session.pending.size) {
          const packets = [...session.pending.values()].flatMap(
            (publication) => [
              sendQos1(
                session,
                publication,
                Boolean(
                  publication.transmissions > 0 || publication.firstAttemptLost,
                ),
              ),
              sendQos1(session, publication, true),
            ],
          );
          socket.write(Buffer.concat(packets));
        }
      } else if (type === 8) {
        connection.session.connectionSubscriptions++;
        const topics = [];
        const granted = [];
        for (let index = 2; index + 2 < payload.length; ) {
          const topic = mqttString(payload, index);
          const requested = payload[topic.offset];
          topics.push(topic.value);
          granted.push(requested);
          connection.session.topics.set(topic.value, requested);
          index = topic.offset + 1;
        }
        subscriptions.set(socket, topics);
        subscriptionPackets.push({
          clientId: connection.clientId,
          connectionNumber,
          topics: [...connection.session.topics],
        });
        socket.write(
          mqttPacket(0x90, Buffer.from([payload[0], payload[1], ...granted])),
        );
      } else if (type === 3) {
        const length = payload.readUInt16BE(0);
        const qos = (header >> 1) & 3;
        const offset = 2 + length + (qos ? 2 : 0);
        outbound.push({
          topic: payload.subarray(2, 2 + length).toString(),
          text: payload.subarray(offset).toString(),
          qos,
          clientId: connection?.clientId,
        });
        if (qos === 1)
          socket.write(
            Buffer.from([0x40, 2, payload[2 + length], payload[3 + length]]),
          );
      } else if (type === 4) {
        const packetId = payload.readUInt16BE(0);
        const publication = connection.session.pending.get(packetId);
        pubacks.push({
          clientId: connection.clientId,
          packetId,
          sequence: publication?.sequence,
        });
        connection.session.pending.delete(packetId);
      } else if (type === 12) socket.write(Buffer.from([0xd0, 0]));
      else if (type === 14) {
        disconnected(connection.session, socket, "mqtt-disconnect");
        socket.end();
      }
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
// This proxy never opens an upstream connection. Real adapter probes stop at
// the loopback CONNECT request, which records the effective stored credentials.
const proxy = createHttpServer((_request, response) => {
  response.writeHead(502).end();
});
proxy.on("connection", (socket) => {
  proxySockets.add(socket);
  socket.on("error", () => {});
  socket.on("close", () => proxySockets.delete(socket));
});
proxy.on("connect", (request, socket) => {
  proxyRequests.push({
    target: request.url,
    authorization: request.headers["proxy-authorization"],
  });
  socket.end(
    "HTTP/1.1 502 Isolated fixture proxy\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
  );
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const proxyAddress = `http://127.0.0.1:${proxy.address().port}/`;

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
      YOMNI_TEST_DATA: profile,
      YOMNI_DATA_DIR: profile,
      YOMNI_PLUGINS_DIR: bundled,
      YOMNI_TRUSTED_CORE_PLUGINS_DIR: bundled,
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
  await page.waitForFunction(() => !!window.yomni);
  const session = await page.evaluate(() => window.yomni.userAccounts.session());
  if (session.setupRequired)
    await page.evaluate(
      ({ username, password }) =>
        window.yomni.userAccounts.setup({
          username,
          displayName: "Channels test",
          password,
        }),
      { username, password },
    );
  else if (!session.user)
    await page.evaluate(
      ({ username, password }) =>
        window.yomni.userAccounts.login(username, password),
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
  if (
    (process.env.YOMNI_CHANNELS_DEBUG_NETWORK ??
      process.env.YOMNI_CHANNELS_DEBUG_NETWORK) === "1"
  ) {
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
    window.yomni.plugins.uiRequest({
      id: "yomni.channels.workbench",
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
      window.yomni.models.saveProfile({
        name: "Channels fixture",
        protocol: "openai-chat",
        baseUrl,
        models: ["channels-test"],
        defaultModel: "channels-test",
      }),
    `http://127.0.0.1:${modelPort}/v1`,
  );
  const enabled = await page.evaluate(async () => {
    const ticket = await window.yomni.plugins.prepareEnable(
      "yomni.default-agent",
      true,
    );
    return ticket.ok
      ? window.yomni.plugins.setEnabled(
          "yomni.default-agent",
          true,
          ticket.value.token,
        )
      : ticket;
  });
  assert(enabled.ok, JSON.stringify(enabled));
  const inventory = await page.evaluate(() =>
    window.yomni.plugins.list("default"),
  );
  const channels = inventory.plugins.find(
    (plugin) => plugin.manifest.id === "yomni.channels",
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
  const emptyState = page.locator(".channels-grid > .yomni-collection-state");
  const assertEmptyState = async () => {
    await expect(emptyState).toHaveClass(/yomni-collection-state-outlined/);
    await expect(emptyState.locator(".yomni-collection-state-icon")).toBeVisible();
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
      (mode) => localStorage.setItem("yomni.theme", JSON.stringify({ mode })),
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
  await expect(page.locator(".channels-grid .yomni-catalog-card")).toHaveCount(10);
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
  proxyEvidence.started = true;
  for (const kind of ["Discord", "Telegram"]) {
    const name = `${kind} proxy credentials`;
    const key = kind.toLowerCase();
    const credentials = {
      initial: [
        `proxy-fixture-${key}-user-one`,
        `proxy-fixture-${key}-pass-one`,
      ],
      replacement: [
        `proxy-fixture-${key}-user-two`,
        `proxy-fixture-${key}-pass-two`,
      ],
      embedded: [
        `proxy-fixture-${key}-embedded-user`,
        `proxy-fixture-${key}-embedded-pass`,
      ],
      explicit: [
        `proxy-fixture-${key}-explicit-user`,
        `proxy-fixture-${key}-explicit-pass`,
      ],
    };
    const markers = Object.values(credentials).flat();
    const withCredentials = ([user, password]) => {
      const url = new URL(proxyAddress);
      url.username = user;
      url.password = password;
      return url.toString();
    };
    const reopen = async () => {
      await page
        .getByRole("button", { name: `编辑 ${name}`, exact: true })
        .click();
      await expect(
        page.getByRole("dialog", { name: "编辑通道", exact: true }),
      ).toBeVisible();
    };
    const saveAndReopen = async () => {
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await reopen();
    };
    const assertSavedProxy = async (stage) => {
      const view = await state();
      const account = view.data.accounts.find(
        (account) => account.name === name,
      );
      assert(account);
      assert.equal(
        account.enabled,
        false,
        "Fixture accounts never connect online",
      );
      const address = page.getByLabel("HTTP 代理", { exact: true });
      const auth = page.getByLabel("代理凭证", { exact: true });
      const inputs = await page
        .locator("input,textarea")
        .evaluateAll((nodes) => nodes.map((node) => node.value));
      const dom = await page.content();
      const snapshot = JSON.stringify(view);
      const result = (proxyEvidence.stages[`${key}.${stage}`] = {
        accountDisabled: !account.enabled,
        address: await address.inputValue(),
        snapshotSafe: markers.every((marker) => !snapshot.includes(marker)),
        domSafe: markers.every((marker) => !dom.includes(marker)),
        inputValuesSafe: markers.every((marker) =>
          inputs.every((value) => !value.includes(marker)),
        ),
        configured: account.secretKeys.includes("http_proxy_auth"),
        authFieldPresent: (await auth.count()) === 1,
      });
      assert.equal(
        result.snapshotSafe,
        true,
        `${kind}: saved credentials stay out of snapshots`,
      );
      assert.equal(
        result.domSafe,
        true,
        `${kind}: saved credentials stay out of editor DOM`,
      );
      assert.equal(
        result.inputValuesSafe,
        true,
        `${kind}: reopened input values never contain saved credentials`,
      );
      await expect(address).toHaveValue(proxyAddress);
      await expect(auth).toHaveValue("");
      await expect(auth).toHaveAttribute("type", "password");
      await expect(auth).toHaveAttribute("placeholder", "已保存，留空保留");
      assert.equal(result.configured, true);
    };
    const verifyEffectiveAuth = async (pair, stage) => {
      const before = proxyRequests.length;
      await page.getByRole("button", { name: "测试连接", exact: true }).click();
      await expect
        .poll(() => proxyRequests.length, { timeout: 25000 })
        .toBeGreaterThan(before);
      await expect(
        page.getByText("连接失败，请检查凭证与网络后重试。", { exact: true }),
      ).toBeVisible({ timeout: 25000 });
      const requests = proxyRequests.slice(before);
      const expected = `Basic ${Buffer.from(pair.join(":")).toString("base64")}`;
      assert(
        requests.every((request) => request.authorization === expected),
        `${kind}: ${stage} uses the effective stored credentials at the local proxy`,
      );
      proxyEvidence.stages[`${key}.${stage}`].effectiveAuthVerified = true;
      proxyEvidence.stages[`${key}.${stage}`].localProxyRequests =
        requests.length;
      await assertSavedProxy(`${stage}.afterProbe`);
    };
    await page.getByRole("tab", { name: /所有通道/ }).click();
    await page.getByRole("button", { name: kind, exact: true }).click();
    await page.getByLabel("名称", { exact: true }).fill(name);
    await page
      .getByLabel("机器人令牌", { exact: true })
      .fill(`${key}-proxy-fixture-token`);
    await page.getByRole("switch", { name: "启用", exact: true }).click();
    await expect(page.getByLabel("代理凭证", { exact: true })).toHaveValue("");
    await page
      .getByLabel("HTTP 代理", { exact: true })
      .fill(withCredentials(credentials.initial));
    await saveAndReopen();
    await assertSavedProxy("initialEmbedded");
    await capture(`desktop-${key}-proxy-saved-light`);
    await verifyEffectiveAuth(credentials.initial, "initialEmbedded");
    await saveAndReopen();
    await assertSavedProxy("unchangedSave");
    await verifyEffectiveAuth(credentials.initial, "unchangedSave");
    await page
      .getByLabel("HTTP 代理", { exact: true })
      .fill(withCredentials(credentials.replacement));
    await saveAndReopen();
    await assertSavedProxy("replacementEmbedded");
    await verifyEffectiveAuth(credentials.replacement, "replacementEmbedded");
    await page
      .getByLabel("HTTP 代理", { exact: true })
      .fill(withCredentials(credentials.embedded));
    await page
      .getByLabel("代理凭证", { exact: true })
      .fill(credentials.explicit.join(":"));
    await saveAndReopen();
    await assertSavedProxy("explicitAuthPrecedence");
    await verifyEffectiveAuth(credentials.explicit, "explicitAuthPrecedence");
    await capture(`desktop-${key}-proxy-updated-light`);
    proxyEvidence.assertions[key] = true;
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name, exact: true }).click();
    await page.getByRole("button", { name: "通道操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "移除通道", exact: true }).click();
    await page
      .getByRole("dialog", { name: "移除通道", exact: true })
      .getByRole("button", { name: "移除", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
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
  assert.equal(
    modelRequests,
    2,
    "Original business-ID flows perform two real model requests",
  );
  qos1Evidence.started = true;
  qos1Evidence.baselineModelRequests = modelRequests;
  qos1Evidence.packetId = 77;
  qos1Evidence.archive = {
    generation: channelsArchive.generation,
    sha256: channelsArchive.sha256,
    source: channelsArchive.source,
  };
  await page
    .getByRole("button", { name: "编辑 MQTT 桌面验收", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "编辑通道", exact: true }),
  ).toBeVisible();
  await page.getByLabel("服务质量", { exact: true }).fill("1");
  const cleanSession = page.getByRole("switch", {
    name: "清理会话",
    exact: true,
  });
  await expect(cleanSession).toBeChecked();
  await cleanSession.click();
  await expect(cleanSession).not.toBeChecked();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await state()).data.statuses[accountId]?.state, {
      timeout: 30000,
    })
    .toBe("connected");
  await expect
    .poll(
      () =>
        [...sessions.values()].filter(
          (session) =>
            !session.clean &&
            session.socket &&
            !session.socket.destroyed &&
            session.topics.get("devices/+/in") === 1,
        ).length,
      { timeout: 30000 },
    )
    .toBe(1);
  await assertMasked();
  const persistent = activePersistentSession();
  qos1Evidence.clientId = persistent.clientId;
  qos1Evidence.assertions.persistentSessionSubscribedAtQos1 = true;
  const textWithoutBusinessId =
    "Execute this ordinary MQTT message without an application ID.";
  const packetId = qos1Evidence.packetId;
  const ackCount = () =>
    pubacks.filter(
      (ack) =>
        ack.clientId === persistent.clientId && ack.packetId === packetId,
    ).length;
  const waitModelReply = async (expected, stage, evidence = qos1Evidence) => {
    try {
      await expect
        .poll(
          () =>
            outbound.some(
              (item) =>
                item.qos === 1 &&
                item.text.includes(
                  `Channels desktop execution completed (${expected}).`,
                ),
            ),
          { timeout: 45000 },
        )
        .toBe(true);
    } finally {
      Object.assign((evidence.stages[stage] ??= {}), {
        expectedModelRequests: expected,
        actualModelRequests: modelRequests,
        pubacks: ackCount(),
        qos1Replies: outbound.filter((item) => item.qos === 1).length,
      });
    }
    await page.waitForTimeout(1000);
    assert.equal(
      modelRequests,
      expected,
      `${stage}: count actual HTTP model executions, not transport bookkeeping`,
    );
    assert.equal(
      outbound.filter((item) =>
        item.text.includes("Channels desktop execution completed"),
      ).length,
      expected,
      `${stage}: exactly one model reply per actual execution`,
    );
  };
  // Both transmissions leave the broker before either PUBACK can return, so
  // the DUP packet is a valid retry of the same outstanding publication.
  const firstQos1 = queueQos1(persistent, packetId, textWithoutBusinessId);
  persistent.socket.write(
    Buffer.concat([
      sendQos1(persistent, firstQos1, false),
      sendQos1(persistent, firstQos1, true),
    ]),
  );
  await expect.poll(ackCount).toBe(2);
  await waitModelReply(3, "firstPublicationAndDuplicate");
  qos1Evidence.assertions.firstDuplicateRunsOnce = true;
  const sameIdNewPublication = queueQos1(
    persistent,
    packetId,
    textWithoutBusinessId,
  );
  persistent.socket.write(sendQos1(persistent, sameIdNewPublication, false));
  await expect.poll(ackCount).toBe(3);
  await waitModelReply(4, "samePacketIdNewDup0");
  qos1Evidence.assertions.reusedIdentifierNewDup0RunsAgain = true;
  assert.equal(
    persistent.pending.size,
    0,
    "Broker has received PUBACK for the previous publication before identifier reuse",
  );
  // This is a different publication with the same packet ID and payload. Its
  // first transport attempt is lost before reaching the client. The resumed
  // session therefore delivers its first observable copy with DUP=1.
  const lostInitialTransmission = queueQos1(
    persistent,
    packetId,
    textWithoutBusinessId,
  );
  lostInitialTransmission.firstAttemptLost = true;
  qos1Evidence.stages.queuedBeforeDisconnect = {
    sequence: lostInitialTransmission.sequence,
    modelRequests,
    priorPubacks: ackCount(),
    firstAttemptReachedClient: false,
  };
  const disconnectedSocket = persistent.socket;
  const connectionCountBeforeResume = connections.length;
  disconnectedSocket.destroy();
  await expect
    .poll(() => connections.length, { timeout: 15000 })
    .toBeGreaterThan(connectionCountBeforeResume);
  const resumed = connections.at(-1);
  assert.equal(
    resumed.clientId,
    persistent.clientId,
    "Persistent reconnect retains the MQTT client ID",
  );
  assert.equal(
    resumed.clean,
    false,
    "Persistent reconnect uses cleanSession=false",
  );
  assert.equal(
    resumed.sessionPresent,
    true,
    "Broker resumes the retained session and subscription",
  );
  qos1Evidence.assertions.resumedSamePersistentSession = true;
  await expect.poll(ackCount, { timeout: 15000 }).toBe(5);
  await waitModelReply(5, "resumedFirstDup1AndDuplicate");
  qos1Evidence.assertions.resumedFirstDup1RunsAndSubsequentDuplicateDoesNot = true;
  assert.equal(
    (await state()).data.routes[0].sessionId,
    route.sessionId,
    "QoS 1 recovery keeps the native Yomni conversation",
  );
  qos1Evidence.assertions.nativeConversationPreserved = true;
  qos1Evidence.finalModelRequests = modelRequests;
  qos1Evidence.pubacks = pubacks.filter(
    (ack) => ack.clientId === persistent.clientId,
  );
  qos1Evidence.publications = publications.filter(
    (publication) => publication.clientId === persistent.clientId,
  );
  await capture("desktop-qos1-conversation-list-light");
  persistenceEvidence.started = true;
  persistenceEvidence.archive = qos1Evidence.archive;
  persistenceEvidence.baselineModelRequests = modelRequests;
  persistenceEvidence.clientId = persistent.clientId;
  persistenceEvidence.nativeSessionId = route.sessionId;
  const recoverOfflinePublication = async (stage, trigger) => {
    await expect
      .poll(async () => (await state()).data.routes[0]?.lastOutcome, {
        timeout: 30000,
      })
      .toBe("completed");
    assert.equal(activePersistentSession(), persistent);
    assert.equal(persistent.pending.size, 0);
    const before = {
      modelRequests,
      pubacks: ackCount(),
      connections: connections.length,
      electronPid: app.process().pid,
    };
    const stageEvidence = (persistenceEvidence.stages[stage] = {
      before,
      expectedModelRequests: modelRequests + 1,
    });
    armedOfflinePublication = {
      session: persistent,
      packetId,
      text: `Execute the offline publication after ${stage}.`,
      stage,
    };
    await trigger();
    await expect
      .poll(
        () =>
          connections
            .slice(before.connections)
            .find((connection) => !connection.clean),
        { timeout: 30000 },
      )
      .toBeTruthy();
    const connection = connections
      .slice(before.connections)
      .find((candidate) => !candidate.clean);
    Object.assign(stageEvidence, {
      connection,
      actualModelRequests: modelRequests,
      electronPid: app.process().pid,
    });
    assert(
      stageEvidence.offlinePublication?.queuedWhileDisconnected,
      `${stage}: broker queued the publication only after the old connection closed`,
    );
    assert.equal(
      connection.clientId,
      persistent.clientId,
      `${stage}: a new adapter retains the persistent MQTT client ID`,
    );
    assert.equal(
      connection.sessionPresent,
      true,
      `${stage}: CONNACK resumes the broker session rather than creating a new one`,
    );
    assert.deepEqual(connection.restoredSubscriptions, [["devices/+/in", 1]]);
    assert(
      connection.queuedPublications.includes(
        stageEvidence.offlinePublication.sequence,
      ),
      `${stage}: the resumed session owns the offline QoS 1 publication`,
    );
    await expect.poll(ackCount, { timeout: 15000 }).toBe(before.pubacks + 2);
    await waitModelReply(
      stageEvidence.expectedModelRequests,
      stage,
      persistenceEvidence,
    );
    const delivered = publications.filter(
      (publication) =>
        publication.sequence === stageEvidence.offlinePublication.sequence,
    );
    assert.equal(delivered.length, 2);
    assert.deepEqual(
      delivered.map((publication) => publication.duplicate),
      [false, true],
      `${stage}: a never-sent offline message starts at DUP=0 and its retry uses DUP=1`,
    );
    assert(
      delivered.every(
        (publication) =>
          publication.connectionNumber === connection.number &&
          publication.beforeResubscribe,
      ),
      `${stage}: retained subscriptions deliver before any fresh SUBSCRIBE`,
    );
    assert.equal((await state()).data.routes.length, 1);
    assert.equal((await state()).data.routes[0].sessionId, route.sessionId);
    Object.assign(stageEvidence, {
      actualModelRequests: modelRequests,
      qos1Replies: outbound.filter((item) => item.qos === 1).length,
      pubacks: ackCount(),
      publications: delivered,
      nativeSessionId: (await state()).data.routes[0].sessionId,
    });
    persistenceEvidence.assertions[stage] = true;
    await assertMasked();
  };
  await recoverOfflinePublication("manualReconnect", async () => {
    await page
      .getByRole("button", { name: "MQTT 桌面验收", exact: true })
      .click();
    await page.getByRole("button", { name: "通道操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "重新连接", exact: true }).click();
  });
  await capture("desktop-persistent-manual-reconnect-light");
  await recoverOfflinePublication("savedAccountAdapter", async () => {
    await page.getByRole("button", { name: "编辑通道", exact: true }).click();
    await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
    await expect(
      page.getByRole("switch", { name: "清理会话", exact: true }),
    ).not.toBeChecked();
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
  await capture("desktop-persistent-save-light");
  await recoverOfflinePublication("electronProcessRestart", async () => {
    const previousPid = app.process().pid;
    await closeApp();
    await expect
      .poll(
        () =>
          persistenceEvidence.stages.electronProcessRestart.offlinePublication
            ?.queuedWhileDisconnected,
        { timeout: 15000 },
      )
      .toBe(true);
    assert.equal(persistent.socket, undefined);
    assert.equal(
      modelRequests,
      persistenceEvidence.stages.electronProcessRestart.before.modelRequests,
      "The broker retains the offline publication while Electron is stopped",
    );
    await launch();
    assert.notEqual(app.process().pid, previousPid);
    await open();
  });
  persistenceEvidence.assertions.nativeConversationPreserved = true;
  persistenceEvidence.finalModelRequests = modelRequests;
  persistenceEvidence.finalQos1Replies = outbound.filter(
    (item) => item.qos === 1,
  ).length;
  assert.equal(
    modelRequests,
    persistenceEvidence.baselineModelRequests + 3,
    "Three adapter/process boundaries each execute exactly one new offline message",
  );
  await page
    .getByRole("button", { name: "MQTT 桌面验收", exact: true })
    .click();
  await page.getByRole("button", { name: "打开对话", exact: true }).click();
  await expect(
    page.getByText(`Channels desktop execution completed (${modelRequests}).`, {
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByText(`Channels desktop execution completed (${modelRequests}).`, {
      exact: true,
    })
    .scrollIntoViewIfNeeded();
  await capture("desktop-persistent-restarted-conversation-light");
  await open();
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "dark" })),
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
  await expect(page.locator(".channels-grid .yomni-catalog-card")).toHaveCount(10);
  await capture("desktop-catalog-dark-narrow");
  await page.getByRole("button", { name: "MQTT", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await capture("desktop-editor-dark-narrow");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("tab", { name: /连接/ }).click();
  await page.evaluate(() =>
    localStorage.setItem("yomni.theme", JSON.stringify({ mode: "light" })),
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
    qos1: qos1Evidence,
    persistentLifecycle: persistenceEvidence,
    proxyCredentials: proxyEvidence,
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
  await writeProxyEvidence("green", {
    passed: true,
    proxyCredentials: proxyEvidence,
    persistentLifecycle: persistenceEvidence,
    qos1: qos1Evidence,
    connections,
    subscriptionPackets,
    pubacks,
    publications,
  });
  console.log(
    "PASS: bundled channels/default agent, real MQTT -> Yomni session -> local model -> MQTT reply, durable business-ID dedupe across Electron restart, QoS1 retries/identifier reuse without business IDs, offline persistent-session recovery across manual reconnect/account save/Electron restart, saved proxy URL credential masking/preservation/replacement/explicit precedence, all 10 channel entries, list/detail/menu/dialog, dark/light/narrow, keyboard Enter/Escape.",
  );
  console.log(JSON.stringify(evidence));
} catch (error) {
  await writeProxyEvidence("red", {
    passed: false,
    failure: String(error),
    modelRequests,
    archive: {
      generation: channelsArchive.generation,
      sha256: channelsArchive.sha256,
      source: channelsArchive.source,
    },
    persistentLifecycle: persistenceEvidence,
    proxyCredentials: proxyEvidence,
    qos1: qos1Evidence,
    connections,
    subscriptionPackets,
    pubacks,
    publications,
  });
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
      qos1: qos1Evidence,
      persistentLifecycle: persistenceEvidence,
      proxyCredentials: proxyEvidence,
      connections,
      pubacks,
    }),
  );
  console.error("Main output:", mainOutput.join("").slice(-10000));
  console.error(
    "Plugin/project diagnostic:",
    JSON.stringify(
      await page
        ?.evaluate(async () => {
          const result = await window.yomni.plugins.list("default");
          return {
            projects: await window.yomni.projects.list(),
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
  for (const socket of proxySockets) socket.destroy();
  await new Promise((resolve) => proxy.close(resolve));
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
