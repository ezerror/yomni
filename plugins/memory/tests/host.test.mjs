import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { defaultConfig } from "../src/types.ts";

test("built plugin integrates with a simulated PAL host and keeps model credentials out of UI snapshots", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pal-memory-host-"));
  const signal = new AbortController();
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    res.setHeader("Content-Type", "application/json");
    if (req.url.includes("/recall"))
      res.end(
        JSON.stringify({
          results: [
            {
              id: "one",
              text: "跨会话记忆",
              document_id: "source",
              entities: [],
            },
          ],
        }),
      );
    else if (req.url.includes("/memories"))
      res.end(JSON.stringify({ items: [], total: 0 }));
    else res.end(JSON.stringify({ version: "1.1.0", features: {} }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  let plugin;
  t.after(async () => {
    signal.abort();
    await plugin?.deactivate();
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  plugin = await import("../dist/index.js");
  await writeFile(
    join(dir, "memory.json"),
    JSON.stringify({
      version: 1,
      sources: {},
      config: {
        ...defaultConfig,
        mode: "remote",
        configured: true,
        url: `http://127.0.0.1:${server.address().port}`,
      },
    }),
  );
  let changes = 0;
  const contributions = await plugin.activate({
    pluginId: "pal.memory",
    storagePath: dir,
    signal: signal.signal,
    grantedPermissions: ["pal.runs.observe"],
    invalidateUi: () => {
      changes++;
    },
    localData: {
      getSecret: async () => "private-test-key",
      hasSecret: async () => true,
    },
  });
  for (let i = 0; i < 30 && changes < 2; i++) await delay(20);
  const request = {
    projectId: "one",
    sessionId: "second-session",
    runId: "run",
    query: "历史",
    maxChars: 1000,
    signal: signal.signal,
    locale: "zh-CN",
  };
  const context = await contributions.contextProviders[0].provide(request);
  assert.match(context[0].text, /跨会话记忆/);
  const tool = await contributions.tools[0].execute({ query: "历史" }, request);
  assert.equal(tool.status, "ok");
  const service = await contributions.services[
    "pal.memory.query"
  ].methods.search.call(
    { query: "历史" },
    { ...request, caller: "test.consumer", depth: 0 },
  );
  assert.equal(service.status, "ok");
  const beforeMissingProject = requests;
  const missingProject = { ...request, projectId: undefined };
  assert.deepEqual(
    await contributions.contextProviders[0].provide(missingProject),
    [],
  );
  const unavailableSearch = contributions.tools[0].execute(
    { query: "历史" },
    missingProject,
  );
  assert.equal(typeof unavailableSearch.then, "function");
  assert.equal((await unavailableSearch).status, "unavailable");
  assert.equal(requests, beforeMissingProject);
  const view = await contributions.ui[0].render(
    { id: "pal.memory.panel", sessionId: request.sessionId },
    { ...request, projectId: "one" },
  );
  assert.equal(view.data.status, "已连接");
  assert.equal(JSON.stringify(view).includes("private-test-key"), false);
  await contributions.sessionDeleted(
    { projectId: "one", sessionId: "first-session", forgetDerivedData: true },
    signal.signal,
  );
  assert.ok(changes >= 2);
});
