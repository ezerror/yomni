import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";

// Execute Orca's standalone scripted worker through the real Yomni adapter.
// This checks the protocol locally. Orca's WSL daemon is not part of the test.
export async function replayAcpWorker(root, temp, vendor) {
  const grok = vendor === "grok";
  const model = grok ? "lane-model" : "lane/model";
  const project = await createVitest("test", {
    root: fileURLToPath(new URL("../", import.meta.url)), config: false, cache: false, watch: false,
  });
  const reportPath = join(temp, vendor + "-report.json");
  const overrides = {
    ...Object.fromEntries(Object.keys(process.env).filter(k => /^(OPENCODE|ORCA)_/i.test(k)).map(k => [k, ""])),
    XDG_DATA_HOME: join(temp, "data"),
    ORCA_ACP_CONTRACT_REPORT_PATH: reportPath, ORCA_AGENT_SESSION_ID: "isolated",
    ORCA_ACP_CONTRACT_TIMEOUT_MS: "12000", ORCA_ACP_CONTRACT_ACK_PATH: "", GROK_HOME: join(temp, "Grok"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  try {
    const { createAdapters } = await project.import("/src/adapters/registry.ts");
    const adapter = createAdapters(temp, async () => {}).find(a => a.descriptor.id === vendor);
    const executable = join(root, "src/main/acp/__fixtures__/" + vendor + "-acp-scripted-cli.mjs");
    const connection = { id: "local", adapterId: vendor, name: vendor, executable, models: [model] };
    const models = (await adapter.inspect(connection)).models;
    assert.equal(models[0].name, grok ? "Lane model" : "lane/Lane model");
    const report = async () => JSON.parse(await readFile(reportPath, "utf8"));
    if (grok) assert.deepEqual((await report()).methods, ["initialize"]);
    else await assert.rejects(report(), { code: "ENOENT" });
    let binding;
    const runs = [];
    for (const allowed of [false, true]) {
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]);
      const receipts = [];
      const runtime = adapter.runtime(connection, { selection: { model, reasoningEffort: "none" } }, {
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
          if (status !== "waiting") throw status ?? new Error(vendor + " stopped before permission");
        }
      } finally {
        controller.abort();
        await result;
      }
      assert.ok(observed);
      assert.equal(text, "Guest " + vendor + " reply.");
      assert.deepEqual(observed.argv.slice(1), grok ? ["agent", "stdio"] : ["acp"]);
      if (!grok) {
        assert.equal(observed.env.OPENCODE_CLIENT, "acp");
        assert.equal(observed.env.OPENCODE_ENABLE_QUESTION_TOOL, "false");
        assert.equal(observed.env.XDG_DATA_HOME, overrides.XDG_DATA_HOME);
      }
      const optionId = allowed ? (grok ? "allow" : "once") : "reject";
      assert.deepEqual(observed.permissionResponses, [{ outcome: { outcome: "selected", optionId } }]);
      assert.deepEqual(observed.methods, ["initialize", allowed ? "session/load" : "session/new", "session/prompt"]);
      assert.deepEqual(receipts, [true, false]);
      assert.equal(binding.threadId, grok ? "wsl-lane-grok-session" : "ses_wsl_lane_opencode");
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
