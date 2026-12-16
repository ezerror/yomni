// The native CLI uses --listen for both model discovery and the private
// terminal. Only a terminal connection should start the transport fixture.
module.exports = function start({ mode, marker, model }) {
  const endpoint = process.argv[process.argv.indexOf("--listen") + 1];
  if (endpoint === "stdio://") {
    const efforts = mode === "no-effort"
      ? []
      : ["none", "minimal", "low", "medium", "high", "xhigh"];
    const entry = {
      model, displayName: model,
      ...(efforts.length && { defaultReasoningEffort: "low" }),
      supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })),
    };
    const reader = require("node:readline").createInterface({ input: process.stdin });
    reader.on("line", (line) => {
      const { id, method } = JSON.parse(line);
      if (id === undefined) return;
      if (method === "turn/start") process.exit(8);
      let result = {};
      if (method === "model/list") result = { data: [entry] };
      if (method === "account/read") result = { requiresOpenaiAuth: false, account: null };
      if (method === "windowsSandbox/readiness") result = { status: "ready" };
      process.stdout.write(JSON.stringify({ id, result }) + "\n");
    });
    return;
  }
  if (endpoint !== "ws://127.0.0.1:0") process.exit(1);
  if (mode === "no-effort") {
    require("node:fs").writeFileSync(marker, String(process.pid));
    process.exit(9);
  }
  process.env.MODE = mode;
  process.env.MARK = marker;
  require("../../../../plugins/model-cli/tests/fixtures/codex-transport.cjs");
};
