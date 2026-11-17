import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium, expect } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const { activate } = require(join(root, "dist/index.cjs"));
const storagePath = await mkdtemp(join(tmpdir(), "yomni-agent-settings-ui-"));
const controller = new AbortController();
const context = {
  projectId: "fixture-project",
  sessionId: "",
  runId: "settings",
  signal: controller.signal,
};
const modelOptions = {
  tools: [],
  models: [
    {
      profileId: "fixture",
      name: "Test models",
      models: ["Default only", "Deep", "Compatible", "Quick", "No options"],
      efforts: {
        "Default only": ["default"],
        Deep: ["high", "max"],
        Compatible: ["high", "max"],
        Quick: ["low", "high"],
        "No options": [],
      },
      defaultEfforts: {
        "Default only": "default",
        Deep: "high",
        Compatible: "high",
        Quick: "low",
      },
    },
  ],
};
let plugin;
let locale = "en",
  theme = "light";
const listeners = new Set();
const changed = () => {
  for (const response of listeners) response.write("data: changed\n\n");
};
const command = (id) => plugin.commands.find((entry) => entry.id === id);
const execute = (id, input = {}) => command(id).run(input, { context });
plugin = await activate({
  pluginId: "yomni.agents",
  storagePath,
  signal: controller.signal,
  invalidateUi: changed,
  delegation: {
    options: async () => modelOptions,
    roles: async () =>
      (await execute("yomni.agents.resolve", { id: "engineering" })).members,
    spawn: async (_context, definition) => ({
      id: randomUUID(),
      agentId: definition.id,
      name: definition.name,
      status: "completed",
      selection: definition.selection,
    }),
  },
});
const snapshot = () => ({
  locale,
  slot: "settings",
  theme: { mode: theme, accent: "#ef6624", colors: {} },
  view: { title: "Agents", children: [] },
});
const bridge = `
  const changed=new Set(); const themes=new Set();
  const stream=new EventSource('/changes'); stream.onmessage=()=>changed.forEach(fn=>fn());
  window.yomniPlugin={
    snapshot:async()=>await (await fetch('/snapshot')).json(),
    ready:async()=>{},
    onChanged:(fn)=>{changed.add(fn);return ()=>changed.delete(fn)},
    onThemeChanged:(fn)=>{themes.add(fn);return ()=>themes.delete(fn)},
    command:{execute:async(id,input)=>{const r=await fetch('/command',{method:'POST',body:JSON.stringify({id,input})});if(!r.ok)throw new Error(await r.text());return r.json();}}
  };
`;
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/changes") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": ready\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (req.url === "/command") {
      const { id, input } = JSON.parse(body);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(await execute(id, input)));
      return;
    }
    if (req.url === "/state") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(await execute("yomni.agents.settings.read")));
      return;
    }
    if (req.url === "/spawn") {
      const tool = plugin.tools.find(
        (entry) => entry.definition.id === "agent_spawn",
      );
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          await tool.execute(
            { roleId: "reviewer", task: "Review the fixture" },
            context,
          ),
        ),
      );
      return;
    }
    if (req.url === "/locale") {
      locale = body;
      changed();
    }
    if (req.url === "/supports-max") {
      modelOptions.models[0].efforts.Deep =
        body === "true" ? ["high", "max"] : ["high"];
      res.end("ok");
      return;
    }
    if (req.url === "/theme") {
      theme = body;
      changed();
    }
    if (["/snapshot", "/locale", "/theme"].includes(req.url)) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(snapshot()));
      return;
    }
    if ([".js", ".css"].includes(extname(req.url))) {
      res.setHeader(
        "content-type",
        req.url.endsWith(".css") ? "text/css" : "text/javascript",
      );
      res.end(await readFile(join(root, "dist/ui", req.url.slice(1))));
      return;
    }
    res.setHeader("content-type", "text/html;charset=utf-8");
    const html = await readFile(join(root, "dist/ui/settings.html"), "utf8");
    res.end(
      html
        .replace(
          "</head>",
          `<style>html,body{margin:0;background:${theme === "dark" ? "#18191b" : "#fff"}}.agent-settings-ui{min-height:100vh;background:var(--yomni-page)}</style></head>`,
        )
        .replace(
          '<script src="settings.js"></script>',
          `<script>${bridge}</script><script src="settings.js"></script>`,
        ),
    );
  } catch (error) {
    res.statusCode = 500;
    res.end(String(error));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const artifacts = join(root, "artifacts");
await mkdir(artifacts, { recursive: true });
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  });
  const page = await browser.newPage({
    viewport: { width: 1100, height: 900 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  const openReviewer = async () => {
    await page.getByRole("button", { name: /代码审查员/ }).click();
    await expect(
      page.getByRole("heading", { name: "代码审查员", exact: true }),
    ).toBeVisible();
  };
  const chooseModel = async (name) => {
    const input = page.getByRole("combobox", { name: "Model", exact: true });
    await input.click();
    await input.fill(name);
    await page.getByRole("option", { name, exact: true }).click();
  };
  const state = async () => (await page.request.get(`${base}/state`)).json();
  const capture = async (name) => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          [
            ...document.querySelectorAll(
              ".yomni-choice-content,.yomni-select-content",
            ),
          ]
            .filter((node) => node.getBoundingClientRect().width)
            .every((node) => Number(getComputedStyle(node).opacity) > 0.99),
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: join(artifacts, `${name}.png`),
      animations: "disabled",
    });
  };
  await page.goto(base);
  await openReviewer();
  await chooseModel("Deep");
  const effort = page.getByRole("combobox", {
    name: "Reasoning effort",
    exact: true,
  });
  await expect(effort).toHaveText(/High/);
  await effort.click();
  await expect(
    page.getByRole("option", { name: "Maximum", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("option", { name: "Medium", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("option", { name: "Maximum", exact: true }).click();
  const beforeExpiredMetadata = await state();
  await page.request.post(`${base}/supports-max`, { data: "false" });
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(
    page.getByText(
      "Choose an available model and one of its supported reasoning efforts before saving.",
      { exact: true },
    ),
  ).toBeVisible();
  assert.equal((await state()).revision, beforeExpiredMetadata.revision);
  await page.request.post(`${base}/supports-max`, { data: "true" });
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(
    page.getByText("已保存，将在新会话中生效", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await openReviewer();
  await expect(effort).toHaveText(/Maximum/);
  const maximumDispatch = await (
    await page.request.post(`${base}/spawn`)
  ).json();
  assert.equal(maximumDispatch.selection.reasoningEffort, "max");
  assert.equal(maximumDispatch.selection.model, "Deep");
  await chooseModel("Compatible");
  await expect(effort).toHaveText(/Maximum/);
  await chooseModel("Default only");
  await expect(effort).toHaveText(/Model default/);
  await effort.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await capture("agents-default-only-light");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(
    page.getByText("已保存，将在新会话中生效", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await openReviewer();
  await expect(effort).toHaveText(/Model default/);
  const defaultDispatch = await (
    await page.request.post(`${base}/spawn`)
  ).json();
  assert.equal(defaultDispatch.selection.reasoningEffort, "default");
  assert.equal(defaultDispatch.selection.model, "Default only");
  await chooseModel("Deep");
  await expect(effort).toHaveText(/High/);
  await effort.click();
  await page.getByRole("option", { name: "Maximum", exact: true }).click();
  await chooseModel("Quick");
  await expect(effort).toHaveText(/Low/);
  await chooseModel("No options");
  await expect(
    page.getByRole("combobox", { name: "Model", exact: true }),
  ).toHaveAttribute("placeholder", "Quick");
  await expect(
    page.getByText(
      "This model has no available reasoning options. Refresh and choose another model.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(
    page.getByText("已保存，将在新会话中生效", { exact: true }),
  ).toBeVisible();
  const saved = await state();
  assert.equal(
    saved.rows.find((row) => row.id === "reviewer").selection.reasoningEffort,
    "low",
  );
  await page.request.post(`${base}/locale`, { data: "zh-CN" });
  await page.request.post(`${base}/theme`, { data: "dark" });
  await page.reload();
  await openReviewer();
  const chineseModel = page.getByRole("combobox", {
    name: "模型",
    exact: true,
  });
  await chineseModel.click();
  await chineseModel.fill("Deep");
  await page.getByRole("option", { name: "Deep", exact: true }).click();
  await page.getByRole("combobox", { name: "推理强度", exact: true }).click();
  await expect(
    page.getByRole("option", { name: "最高", exact: true }),
  ).toBeVisible();
  await capture("agents-maximum-dark-zh");
  await page.getByRole("option", { name: "最高", exact: true }).click();
  await page.request.post(`${base}/supports-max`, { data: "false" });
  await page.getByRole("button", { name: "保存更改", exact: true }).click();
  await expect(
    page.getByText("请选择可用模型及其支持的推理强度后保存。", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Choose an available model and one of its supported reasoning efforts before saving.",
      { exact: true },
    ),
  ).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(
    `agent settings effort acceptance passed; screenshots: ${artifacts}`,
  );
} finally {
  controller.abort();
  await browser?.close();
  for (const response of listeners) response.end();
  await new Promise((done) => server.close(done));
  await rm(storagePath, { recursive: true, force: true });
}
