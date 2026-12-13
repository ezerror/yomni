import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import {
  collectServiceEvents,
  nativeContributionCall,
  prepareAccount,
  workbenchPage,
} from "./native-services.mjs";

const artifacts = resolve("artifacts/desktop", `welcome-refresh-${Date.now()}`);
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(join(artifacts, "profile-"));
const memoryPath = join(data, "data/plugins/storage/yomni.memory/memory.json");
let completed = false;
let polls = 0;
const server = createServer((request, response) => {
  response.setHeader("Content-Type", "application/json");
  if (request.url.includes("/operations/")) {
    polls++;
    response.end(
      JSON.stringify({ status: completed ? "completed" : "processing" }),
    );
  } else {
    response.end(JSON.stringify({ version: "1.1.0" }));
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
await mkdir(join(data, "data/plugins/storage/yomni.memory"), { recursive: true });
await writeFile(
  memoryPath,
  JSON.stringify({
    version: 1,
    config: {
      mode: "remote",
      url: `http://127.0.0.1:${server.address().port}`,
      automatic: true,
      configured: true,
    },
    sources: {
      fixture: {
        id: "fixture",
        project: "welcome-fixture",
        session: "fixture",
        label: "Welcome regression",
        text: "Local test fixture",
        truncated: false,
        timestamp: new Date().toISOString(),
        operation: "fixture-operation",
        state: "submitted",
        attempts: 0,
        nextAttempt: 0,
      },
    },
  }),
);
const env = {
  ...process.env,
  YOMNI_TEST_DATA: data,
  YOMNI_DATA_DIR: data,
  ELECTRON_RENDERER_URL: "",
};
for (const name of [
  "ELECTRON_RUN_AS_NODE",
  "YOMNI_PLUGINS_DIR",
  "YOMNI_TRUSTED_CORE_PLUGINS_DIR",
])
  delete env[name];
const result = { artifacts, passed: false };
const errors = [];
let app, page;
try {
  app = await electron.launch({
    args: [resolve("tests/desktop/bootstrap.mjs")],
    env,
  });
  page = await workbenchPage(app);
  page.on("pageerror", (error) => errors.push(error.message));
  await prepareAccount(page);
  const choice = page.getByRole("button", { name: /选择智能体或团队|Choose an assistant or team/ });
  await expect(page.locator(".composer textarea:visible").first()).toBeVisible();
  await expect(choice).toHaveCount(0);

  // Activate the real bundled memory owner through its ordinary UI request.
  await page.evaluate(() =>
    globalThis.yomniPlatform.ui.uiRequest({
      id: "yomni.memory.panel",
      sessionId: "",
      locale: "en",
    }),
  );
  await expect.poll(() => polls, { timeout: 15000 }).toBeGreaterThan(0);
  await collectServiceEvents(
    page,
    "pluginCatalog",
    "changed",
    "__welcomeChanges",
  );
  await app.evaluate(({ ipcMain }) => {
    globalThis.__welcomeReads = 0;
    globalThis.__welcomeReadPaths = [];
    const original = ipcMain._invokeHandlers.get("plugins:slot-call");
    ipcMain._invokeHandlers.set("plugins:slot-call", async (event, raw) => {
      let request = raw?.request;
      const path = [];
      while (request?.request) {
        path.push({
          operation: request.operation,
          slot: request.slot,
          mount: request.mount,
          handle: request.handle,
        });
        request = request.request;
      }
      if (request?.alias === "executors" && request.method === "list") {
        globalThis.__welcomeReads++;
        globalThis.__welcomeReadPaths.push({ slot: raw.slot, path });
      }
      return original(event, raw);
    });
  });
  const baselinePolls = polls;
  await expect
    .poll(() => polls, { timeout: 15000 })
    .toBeGreaterThanOrEqual(baselinePolls + 3);
  assert.equal(await app.evaluate(() => globalThis.__welcomeReads), 0);
  await expect(choice).toHaveCount(0);

  // A real memory completion still updates its UI, without refreshing executors.
  completed = true;
  await expect
    .poll(
      async () =>
        JSON.parse(await readFile(memoryPath, "utf8")).sources.fixture.state,
      { timeout: 10000 },
    )
    .toBe("done");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          globalThis.__welcomeChanges.filter(
            (event) => event.owner === "yomni.memory",
          ).length,
      ),
    )
    .toBeGreaterThan(0);
  assert.equal(await app.evaluate(() => globalThis.__welcomeReads), 0);
  await expect(choice).toHaveCount(0);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.isVisible())
      .setSize(840, 720),
  );
  await expect(choice).toHaveCount(0);
  await page.screenshot({ path: join(artifacts, "narrow-welcome.png") });
  assert.deepEqual(errors, []);
  result.polls = polls;
  result.changes = await page.evaluate(() => globalThis.__welcomeChanges);
  result.executorReads = await app.evaluate(() => globalThis.__welcomeReads);
  result.pageErrors = errors;
  result.passed = true;
  const closed = app.waitForEvent("close");
  void nativeContributionCall(
    page,
    ["yomni.app-shell.workspace"],
    "application",
    "quit",
  ).catch(() => {});
  await closed;
  app = undefined;
} catch (error) {
  result.error = error.stack;
  result.polls = polls;
  if (page && !page.isClosed()) {
    result.changes = await page
      .evaluate(() => globalThis.__welcomeChanges)
      .catch(() => undefined);
    result.readPaths = await app
      .evaluate(() => globalThis.__welcomeReadPaths)
      .catch(() => undefined);
  }
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  throw error;
} finally {
  if (app) {
    const closed = app.waitForEvent("close", { timeout: 10000 });
    void nativeContributionCall(
      page,
      ["yomni.app-shell.workspace"],
      "application",
      "quit",
    ).catch(() => {});
    await closed.catch(() => app.process().kill());
  }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}
