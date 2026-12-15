import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";

// Execute Orca's standalone scripted worker through the real Yomni adapter.
// This checks the protocol locally. Orca's WSL daemon is not part of the test.
export async function replayGrok(root, temp) {
  const project = await createVitest("test", {
    root: fileURLToPath(new URL("../", import.meta.url)), config: false, cache: false, watch: false,
  });
  const reportPath = join(temp, "grok-report.json");
  const overrides = {
    ORCA_ACP_CONTRACT_REPORT_PATH: reportPath, ORCA_AGENT_SESSION_ID: "isolated",
    ORCA_ACP_CONTRACT_TIMEOUT_MS: "12000", ORCA_ACP_CONTRACT_ACK_PATH: "", GROK_HOME: join(temp, "Grok"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  try {
    const { createAdapters } = await project.import("/src/adapters/registry.ts");
    const adapter = createAdapters(temp, async () => {}).find(a => a.descriptor.id === "grok");
    const executable = join(root, "src/main/acp/__fixtures__/grok-acp-scripted-cli.mjs");
    const connection = { id: "local", adapterId: "grok", name: "Grok", executable, models: ["lane-model"] };
    const models = (await adapter.inspect(connection)).models;
    assert.equal(models[0].name, "Lane model");
    const report = async () => JSON.parse(await readFile(reportPath, "utf8"));
    assert.deepEqual((await report()).methods, ["initialize"]);
    let binding;
    const runs = [];
    for (const allowed of [false, true]) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]);
      const receipts = [];
      const runtime = adapter.runtime(connection, { selection: { model: "lane-model", reasoningEffort: "none" } }, {
        load: async () => binding, save: async (_, state) => { binding = state; receipts.push(!!state.pending); },
        approve: async () => allowed,
      });
      const messages = (allowed ? ["one","two"] : ["one"]).map(id => ({ id, role:"user", createdAt:"", content:id }));
      let text = "";
      const result = (async () => {
        try {
          for await (const event of runtime.run({ sessionId:"chat", runId:messages.at(-1).id, workspacePath:temp,
            messages, signal, tools:[] })) if (event.type === "text-delta") text += event.text;
          return null;
        } catch (error) { return error; }
      })();
      let observed;
      try {
        while (!signal.aborted) {
          if (text) {
            const row = await report().catch(() => null);
            if (row?.permissionResponses?.length) { observed = row; break; }
          }
          const status = await Promise.race([result, delay(10, "waiting")]);
          if (status !== "waiting") throw status ?? new Error("Grok stopped before permission");
        }
      } finally {
        controller.abort();
        await result;
      }
      assert.ok(observed);
      assert.equal(text, "Guest grok reply.");
      assert.deepEqual(observed.argv.slice(1), ["agent", "stdio"]);
      assert.deepEqual(observed.permissionResponses, [{ outcome: { outcome: "selected", optionId: allowed ? "allow" : "reject" } }]);
      assert.deepEqual(observed.methods, ["initialize", allowed ? "session/load" : "session/new", "session/prompt"]);
      assert.deepEqual(receipts, [true, false]);
      assert.equal(binding.threadId, "wsl-lane-grok-session");
      const final = await report();
      assert.equal(final.methods.at(-1), "session/cancel");
      assert.equal(final.prompts.length, 1);
      if (allowed) assert.deepEqual(final.prompts[0], [{ type:"text", text:"two" }]);
      runs.push({ methods: final.methods, allowed });
    }
    return runs;
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await project.close();
  }
}
