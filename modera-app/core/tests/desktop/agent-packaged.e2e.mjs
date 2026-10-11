import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rename, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, relative, isAbsolute } from "node:path";
import assert from "node:assert/strict";
import { enableDefaultAgent } from "./agent-runtime.mjs";

const product = resolve(process.argv[2]);
const example = resolve(process.argv[3]);
const releaseRoot = resolve("release");
const inside = relative(releaseRoot, product);
if (inside.startsWith("..") || isAbsolute(inside))
  throw new Error("Use an isolated release product, not a user installation");
const evidence = resolve(
  "artifacts/m5-agent-substrate",
  `packaged-${Date.now()}`,
);
await mkdir(evidence, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "modera-m5-packaged-"));
const overlay = join(data, "overlay.yml");
const selected = (provider, service) =>
  writeFile(
    overlay,
    `version: 1\nprofiles:\n  default:\n    services:\n      host:\n        agent: { provider: ${provider}, service: ${service} }\n`,
  );
const agentDirectory = resolve(product, "resources/plugins/default-agent");
const heldDirectory = resolve(product, "m5-held-default-agent");
for (const target of [agentDirectory, heldDirectory]) {
  const local = relative(product, target);
  if (local.startsWith("..") || isAbsolute(local))
    throw new Error("Unsafe artifact move");
}
await readFile(join(example, "dist/index.cjs"));
const requests = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = JSON.parse(body);
  requests.push(input);
  const text = input.messages.some((message) => message.role === "system")
    ? "M5_DEFAULT_OK"
    : "M5_SAMPLE_OK";
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const env = {
  ...process.env,
  MODERA_DATA_DIR: data,
  MODERA_CONFIG: overlay,
  NODE_PATH: "",
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
let app,
  held = false;
async function launch() {
  app = await electron.launch({
    executablePath: join(product, "Modera.exe"),
    args: [],
    cwd: data,
    env,
  });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.ok(
    (await app.evaluate(({ app }) => app.getAppPath())).startsWith(product),
  );
  const page = await app.firstWindow();
  await expect(
    page.getByRole("textbox", { name: "消息", exact: true }),
  ).toBeEditable();
  return page;
}
async function send(page, message) {
  await page.getByRole("textbox", { name: "消息", exact: true }).fill(message);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}
try {
  await selected("modera.default-agent", "modera.default-agent.runtime");
  await rename(agentDirectory, heldDirectory);
  held = true;
  let page = await launch();
  const empty = await page.evaluate(async () =>
    window.modera.plugins.list((await window.modera.projects.list()).activeId),
  );
  assert.ok(
    !empty.plugins.some((item) => item.manifest.id === "modera.default-agent"),
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".settings-nav")).toBeVisible();
  await page.screenshot({ path: join(evidence, "without-agent-settings.png") });
  await page.getByRole("button", { name: "返回对话", exact: true }).click();
  await page.evaluate(async (baseUrl) => {
    await window.modera.models.saveProfile({
      name: "M5 fixture",
      protocol: "openai-chat",
      baseUrl,
      defaultModel: "fixture",
      models: ["fixture"],
    });
  }, `http://127.0.0.1:${server.address().port}/v1`);
  await page.reload();
  await page.evaluate(() => {
    window.failures = [];
    window.modera.runs.onEvent((event) => {
      if (event.type === "run.failed") window.failures.push(event);
    });
  });
  await send(page, "missing provider probe");
  await expect.poll(() => page.evaluate(() => window.failures.length)).toBe(1);
  assert.equal(requests.length, 0);
  const failure = await page.evaluate(() => window.failures[0]);
  // Plugin management remains operational with the default implementation physically absent.
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, example);
  await page.evaluate(async () => {
    await window.modera.plugins.importDirectory();
    const ticket = await window.modera.plugins.prepareEnable(
      "example.pass-through-agent",
      null,
      true,
    );
    await window.modera.plugins.setEnabled(
      "example.pass-through-agent",
      null,
      true,
      ticket.value.token,
    );
  });
  await app.close();
  app = undefined;
  await selected(
    "example.pass-through-agent",
    "example.pass-through-agent.runtime",
  );
  page = await launch();
  await send(page, "sample provider probe");
  await expect(page.locator(".message-row.assistant").last()).toContainText(
    "M5_SAMPLE_OK",
  );
  await page.screenshot({ path: join(evidence, "sample-agent.png") });
  await app.close();
  app = undefined;
  await rename(heldDirectory, agentDirectory);
  held = false;
  await selected("modera.default-agent", "modera.default-agent.runtime");
  page = await launch();
  await enableDefaultAgent(app, page);
  await send(page, "default provider probe");
  await expect(page.locator(".message-row.assistant").last()).toContainText(
    "M5_DEFAULT_OK",
  );
  await page.screenshot({ path: join(evidence, "default-agent.png") });
  assert.equal(requests.length, 2);
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(
      {
        passed: true,
        product,
        example,
        data,
        empty,
        failure,
        requests,
        model:
          "local deterministic fixture; not a real-model quality evaluation",
      },
      null,
      2,
    ),
  );
  console.log(
    `Packaged no-Agent management, missing-provider failure, external replacement and default restoration passed: ${evidence}`,
  );
} catch (error) {
  await writeFile(join(evidence, "failure.txt"), String(error.stack ?? error));
  if (app)
    await (
      await app.firstWindow()
    )
      .screenshot({ path: join(evidence, "failure.png") })
      .catch(() => {});
  throw error;
} finally {
  await app?.close();
  if (held) await rename(heldDirectory, agentDirectory);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
