// Copied beside the isolated test project. Never loads an account or a provider SDK.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const trace = path.join(__dirname, "acp.jsonl");
const family = "gemini-4-neon";
const levels = ["high", "medium", "low"];
const thread = "local-agy-session";
const reply = (data) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
const separate = fs.existsSync(path.join(__dirname, "separate-levels"));
let selected = family + "-medium";
let opened;

if (process.argv.includes("--version")) {
  console.log("1.5.15");
  process.exit(0);
}
assert.equal(process.argv[2], "acp");
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    const send = (result) => reply({ id, result });
    if (method === "initialize")
      return send({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
      });
    if (method === "session/new" || method === "session/load") {
      if (method === "session/load") assert.equal(params.sessionId, thread);
      opened = method;
      if (separate)
        return send({
          sessionId: thread,
          configOptions: [
            {
              id: "model",
              category: "model",
              type: "select",
              currentValue: family,
              options: [
                { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
                { value: family, name: "Gemini 4 Neon" },
              ],
            },
            {
              id: "level",
              category: "thought_level",
              type: "select",
              currentValue: "medium",
              options: [...levels]
                .reverse()
                .map((value) => ({ value, name: value })),
            },
          ],
        });
      const availableModels = [
        { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
        ...levels.map((level) => ({
          modelId: family + "-" + level,
          name: "Gemini 4 Neon (" + level + ")",
        })),
      ];
      return send({
        sessionId: thread,
        models: { availableModels, currentModelId: selected },
      });
    }
    if (method === "session/set_config_option") {
      assert.ok(separate);
      assert.equal(params.configId, "level");
      assert.ok(levels.includes(params.value));
      selected = family + "-" + params.value;
      return send({});
    }
    if (method === "session/set_model") {
      assert.ok(!separate);
      selected = params.modelId;
      return send({});
    }
    if (method === "session/prompt") {
      const input = params.prompt.map((item) => item.text).join("\n");
      const seen = ["alpha-fixture", "beta-fixture", "gamma-fixture"].filter(
        (mark) => input.includes(mark),
      );
      fs.appendFileSync(
        trace,
        JSON.stringify({
          selected,
          opened,
          thread: params.sessionId,
          seen,
          pid: process.pid,
        }) + "\n",
      );
      reply({
        method: "session/update",
        params: {
          sessionId: thread,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "Received " + seen.join(", ") + " on " + selected,
            },
          },
        },
      });
      return send({ stopReason: "end_turn" });
    }
    return send({});
  });
