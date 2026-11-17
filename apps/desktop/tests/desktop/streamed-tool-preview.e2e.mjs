import { _electron as electron, expect } from "@playwright/test";
import { createServer } from "node:http";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const artifacts = resolve(
  "artifacts/desktop",
  `streamed-tool-preview-${Date.now()}`,
);
const data = join(artifacts, "profile");
await mkdir(data, { recursive: true });
const file = "streamed-preview.html";
const cancelledFile = "cancelled-preview.html";
const content = `<main>\n${"<p>Tool input streamed in small pieces.</p>\n".repeat(135)}</main>\n`;
const fragmentSize = 4;
const gates = new Map();
const result = { passed: false, artifacts, argumentChunks: 0 };
const errors = [];
const logs = [];
const server = createServer(async (request, response) => {
  if (request.method === "GET") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "fixture" }] }));
    return;
  }
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const input = JSON.parse(raw);
  const prompt = input.messages
    .filter((item) => item.role === "user")
    .at(-1)?.content;
  const target = prompt === "Cancel the streamed file" ? cancelledFile : file;
  response.setHeader("Content-Type", "text/event-stream");
  const send = (delta, finish_reason = null) =>
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
    );
  const finish = () => response.end("data: [DONE]\n\n");
  if (
    !input.tools?.some((tool) => tool.function.name === "filesystem_create") ||
    input.messages.some((item) => item.role === "tool")
  ) {
    send({ content: "STREAMED_WRITE_OK" }, "stop");
    finish();
    return;
  }
  const call = (delta) => send({ tool_calls: [{ index: 0, ...delta }] });
  call({
    id: `call-${target}`,
    type: "function",
    function: { name: "filesystem_create", arguments: "{" },
  });
  const args = JSON.stringify({ path: target, content });
  // Leave a visible draft before offering the rest of the arguments.
  const prefix = JSON.stringify({ path: target }).slice(1, -1);
  setTimeout(() => {
    if (!response.destroyed) call({ function: { arguments: prefix } });
  }, 100);
  let position = prefix.length + 1;
  gates.set(target, () => {
    if (response.destroyed) return;
    const end = Math.min(args.length, position + fragmentSize * 80);
    for (; position < end; position += fragmentSize) {
      call({
        function: { arguments: args.slice(position, position + fragmentSize) },
      });
      result.argumentChunks++;
    }
    if (position < args.length) return true;
    send({}, "tool_calls");
    finish();
    return false;
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.YOMNI_PLUGINS_DIR;
delete env.YOMNI_TRUSTED_CORE_PLUGINS_DIR;
if (process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS) {
  env.YOMNI_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_TRUSTED_CORE_PLUGINS_DIR =
    process.env.YOMNI_E2E_PLUGINS ?? process.env.YOMNI_E2E_PLUGINS;
  env.YOMNI_DEFAULT_CONFIG = resolve("config/default.yml");
}
result.pluginRoot =
  env.YOMNI_PLUGINS_DIR ?? resolve("artifacts/product-plugins");
const packageLock = JSON.parse(
  await readFile("plugin-packages/lock.json", "utf8"),
);
result.pluginGenerations = await Promise.all(
  packageLock.plugins
    .filter((item) =>
      ["yomni.runs", "yomni.app-conversations", "yomni.agent-tools"].includes(
        item.id,
      ),
    )
    .map(async (item) => ({
      id: item.id,
      expectedGeneration: item.generation,
      actualInstallation: await realpath(
        join(result.pluginRoot, item.directory),
      ).catch((error) => String(error)),
    })),
);
let app, page;
const stopName = "停止";
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
    timeout: 60000,
  });
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on("data", (chunk) => logs.push(String(chunk)));
  page = await workbenchPage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning")
      logs.push(`[renderer warning] ${message.text()}\n`);
    if (
      message.type() === "error" &&
      /tool presentation renderer|Tool call unavailable|File change preview unavailable/i.test(
        message.text(),
      )
    )
      errors.push(message.text());
  });
  await prepareAccount(page);
  const input = page.locator(".composer textarea");
  await expect(input).toBeEditable({ timeout: 30000 });
  const call = (alias, method, value = {}) =>
    nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      alias,
      method,
      value,
    );
  const profile = await call("modelOperations", "save", {
    name: "Streaming fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "fixture-key",
    defaultModel: "fixture",
    models: ["fixture"],
    enabled: true,
  });
  await call("modelOperations", "setDefault", {
    selection: {
      profileId: profile.id,
      model: "fixture",
      reasoningEffort: "none",
    },
  });
  const project = await call("projects", "get", { id: "default" });
  if (!resolve(project.path).startsWith(data + sep))
    throw new Error("Fixture workspace escaped the isolated profile");

  const submit = async (prompt) => {
    await input.fill(prompt);
    await input.press("Enter");
  };
  const previewJournal = async (name) => {
    const journals = join(data, "data/plugins/storage/yomni.run-state/state");
    for (const entry of await readdir(journals)) {
      if (!entry.endsWith(".events.jsonl")) continue;
      const events = await readFile(join(journals, entry), "utf8");
      if (events.includes(`"preview":{"path":"${name}"`)) return events;
    }
  };
  const waitForPreview = async (name) => {
    await expect
      .poll(async () => !!(await previewJournal(name)), { timeout: 30000 })
      .toBe(true);
    await expect(
      page.getByText("1 个文件已更改", { exact: true }),
    ).toBeVisible();
  };
  const awaitIdle = () =>
    expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible(
      { timeout: 30000 },
    );

  await submit("Write the streamed file");
  await waitForPreview(file);
  await expect(readFile(join(project.path, file))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await page.screenshot({ path: join(artifacts, "preview.png") });
  console.log("Live preview observed", artifacts);
  const releasedAt = performance.now();
  const previewActivity = page.locator(".yomni-agent-activity-toggle").first();
  if ((await previewActivity.getAttribute("aria-expanded")) !== "true")
    await previewActivity.click();
  await expect(previewActivity).toHaveAttribute("aria-expanded", "true");
  const summary = page
    .locator(".yomni-tool-execution-summary")
    .filter({ hasText: file })
    .first();
  await expect(summary).toBeVisible();
  if ((await summary.getAttribute("aria-expanded")) !== "true")
    await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  result.previewExpansion = [];
  let previousLength = 0;
  const previewLength = async () => {
    const events = (await previewJournal(file))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    return Math.max(
      0,
      ...events
        .filter((event) => event.type === "tool.input.delta")
        .map((event) => event.payload?.preview?.text?.length ?? 0),
    );
  };
  while (gates.get(file)()) {
    await expect.poll(previewLength).toBeGreaterThan(previousLength);
    previousLength = await previewLength();
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    result.previewExpansion.push({
      length: previousLength,
      expanded: await summary.getAttribute("aria-expanded"),
      identity: await summary.getAttribute("aria-controls"),
    });
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    if (result.previewExpansion.length === 1)
      await page.screenshot({ path: join(artifacts, "expanded-preview.png") });
  }
  await expect
    .poll(
      async () => {
        const allow = page.getByRole("button", { name: "允许", exact: true });
        if (await allow.isVisible()) await allow.click();
        return page.getByRole("log").innerText();
      },
      { timeout: 65000 },
    )
    .toContain("STREAMED_WRITE_OK");
  await awaitIdle();
  result.writeMs = Math.round(performance.now() - releasedAt);
  expect(await readFile(join(project.path, file), "utf8")).toBe(content);
  result.previewDeliveries = (await previewJournal(file))
    .trim()
    .split("\n")
    .filter((line) => JSON.parse(line).type === "tool.input.delta").length;
  expect(result.previewDeliveries).toBeGreaterThan(0);
  expect(result.previewDeliveries).toBeLessThan(result.argumentChunks / 2);
  result.write = true;
  console.log("Streamed write completed", result.writeMs);

  await page.getByRole("button", { name: "新对话", exact: true }).click();
  await submit("Cancel the streamed file");
  await waitForPreview(cancelledFile);
  await page.getByRole("button", { name: stopName, exact: true }).click();
  await awaitIdle();
  await expect(
    readFile(join(project.path, cancelledFile)),
  ).rejects.toMatchObject({ code: "ENOENT" });
  result.cancel = true;

  await page
    .getByText("Write the streamed file", { exact: true })
    .first()
    .click();
  await expect(page.getByRole("log")).toContainText("STREAMED_WRITE_OK");
  const activity = page.locator(".yomni-agent-activity-toggle").first();
  if ((await activity.getAttribute("aria-expanded")) !== "true")
    await activity.click();
  await expect(
    page.getByRole("log").getByText(file, { exact: true }).first(),
  ).toBeVisible();
  await page.evaluate(() =>
    window.yomniPlatform.services.call("appearance", "setMode", { mode: "dark" }),
  );
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: join(artifacts, "history.png") });
  result.history = true;
  result.slotErrors =
    logs
      .join("")
      .match(
        /Tool call unavailable|File change preview unavailable|Tool preview is read only/g,
      )?.length ?? 0;
  expect(result.slotErrors).toBe(0);
  expect(errors).toEqual([]);
  result.passed = true;
} catch (error) {
  result.error = error.stack;
  if (page && !page.isClosed()) {
    result.liveSnapshots = await nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "runsQuery",
      "list",
      { args: [] },
    )
      .then((items) =>
        items.map((item) => ({
          sessionId: item.sessionId,
          runId: item.runId,
          status: item.status,
          eventSequence: item.eventSequence,
          toolCalls: item.toolCalls?.map((call) => ({
            id: call.id,
            name: call.name,
            preview: call.input?.__streamingPreview,
          })),
        })),
      )
      .catch((error) => ({ error: String(error) }));
    result.uiStores = await page
      .evaluate(() => {
        const node = document.getElementById("root");
        const key = Object.keys(node).find((key) =>
          key.startsWith("__reactContainer$"),
        );
        const root = node[key]?.stateNode?.current ?? node[key];
        const pending = [root],
          seen = new Set(),
          stores = [];
        while (pending.length) {
          const fiber = pending.pop();
          if (!fiber || seen.has(fiber)) continue;
          seen.add(fiber);
          if (fiber.child) pending.push(fiber.child);
          if (fiber.sibling) pending.push(fiber.sibling);
          const hooks = new Set();
          for (
            let hook = fiber.memoizedState;
            hook && !hooks.has(hook);
            hook = hook.next
          ) {
            hooks.add(hook);
            const value = hook.memoizedState;
            if (
              value &&
              typeof value.getAll === "function" &&
              typeof value.getSession === "function"
            )
              stores.push(
                Object.fromEntries(
                  Object.entries(value.getAll()).map(([id, state]) => [
                    id,
                    {
                      runId: state.runId,
                      toolCalls: state.toolCalls?.map((call) => ({
                        id: call.id,
                        name: call.name,
                        preview: call.input?.__streamingPreview,
                      })),
                      outcome: state.outcome,
                    },
                  ]),
                ),
              );
          }
        }
        return stores;
      })
      .catch((error) => ({ error: String(error) }));
  }
  if (page && !page.isClosed())
    await page
      .screenshot({ path: join(artifacts, "failure.png"), timeout: 5000 })
      .catch(() => {});
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  const child = app?.process();
  try {
    if (app && child.exitCode === null && page && !page.isClosed()) {
      const closed = app.waitForEvent("close", { timeout: 20000 });
      void nativeContributionCall(
        page,
        ["yomni.app-shell.workspace"],
        "application",
        "quit",
      ).catch(() => {});
      await closed;
    } else if (app && child.exitCode === null) await app.close();
    result.exited = !child || child.exitCode !== null;
  } finally {
    result.handlerErrors = logs
      .join("")
      .split("\n")
      .filter((line) => line.includes("Error occurred in handler"));
    if (result.handlerErrors.length || errors.length) {
      result.passed = false;
      process.exitCode = 1;
    }
    await writeFile(
      join(artifacts, "result.json"),
      JSON.stringify({ ...result, errors }, null, 2),
    );
    await writeFile(join(artifacts, "host.log"), logs.join(""));
    console.log(JSON.stringify(result));
  }
}
