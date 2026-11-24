import {
  toolProviderFixture,
  readPluginManifest,
} from "../../../tools/test-fixtures/tool-provider-client.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { defaultConfig } from "../src/types.ts";

test("built plugin integrates with a simulated Yomni host and keeps model credentials out of UI snapshots", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "yomni-memory-host-"));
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
    try {
      await plugin?.deactivate?.();
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const loaded = await import("../dist/index.cjs");
  plugin = loaded.default ?? loaded;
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
  const provider = await toolProviderFixture(
    plugin.activate,
    {
      pluginId: "yomni.memory",
      storagePath: dir,
      signal: signal.signal,
      grantedPermissions: ["yomni.runs.observe"],
      invalidateUi: () => {
        changes++;
      },
      localData: {
        getSecret: async () => "private-test-key",
        hasSecret: async () => true,
      },
    },
    await readPluginManifest(new URL("..", import.meta.url)),
  );
  const contributions = provider.contributions;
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
  const context = await provider.serviceCall(
    "yomni.agent-support.context-provider",
    "collect",
    { ...request, signal: undefined },
    request,
  );
  assert.match(context[0].text, /跨会话记忆/);
  const toolContext = {
    projectId: request.projectId,
    sessionId: request.sessionId,
    runId: request.runId,
    signal: request.signal,
  };
  const tool = await provider.invoke(
    "memory_search",
    { query: "历史" },
    toolContext,
  );
  assert.equal(tool.status, "ok");
  const service = await contributions.services[
    "yomni.memory.query"
  ].methods.search.call(
    { query: "历史" },
    { ...request, caller: "test.consumer", depth: 0 },
  );
  assert.equal(service.status, "ok");
  const beforeMissingProject = requests;
  const missingProject = { ...request, projectId: undefined };
  assert.deepEqual(
    await provider.serviceCall(
      "yomni.agent-support.context-provider",
      "collect",
      { ...missingProject, signal: undefined },
      missingProject,
    ),
    [],
  );
  const unavailableSearch = provider.invoke(
    "memory_search",
    { query: "历史" },
    { ...toolContext, projectId: undefined },
  );
  assert.equal(typeof unavailableSearch.then, "function");
  assert.equal((await unavailableSearch).status, "unavailable");
  assert.equal(requests, beforeMissingProject);
  const view = await contributions.renderers[0].render(
    { id: "yomni.memory.panel", sessionId: request.sessionId },
    { ...request, projectId: "one" },
  );
  assert.equal(view.data.status, "已连接");
  assert.equal(JSON.stringify(view).includes("private-test-key"), false);
  await provider.serviceCall(
    "yomni.agent-support.cleanup-provider",
    "deliver",
    { projectId: "one", sessionId: "first-session", forgetDerivedData: true },
    {
      projectId: "one",
      sessionId: "first-session",
      runId: "run",
      signal: signal.signal,
    },
  );
  assert.ok(changes >= 2);
});
