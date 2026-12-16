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
  const started = () => require("node:fs").writeFileSync(marker, String(process.pid));
  if (mode === "no-effort" || mode === "exit-before-listen") {
    started();
    process.exit(7);
  }
  if (mode !== "rejected" && mode !== "init-closed") process.exit(1);
  const { WebSocketServer } = require("ws");
  const server = new WebSocketServer({
    host: "127.0.0.1", port: 0,
    verifyClient(_info, done) {
      if (mode === "rejected") {
        started();
        return done(false, 403, "PRIVATE");
      }
      done(true);
    },
  });
  server.once("listening", () => {
    process.stdout.write("listening on: ws://127.0.0.1:" + server.address().port + "\n");
  });
  server.once("connection", (client) => {
    client.once("message", (raw) => {
      if (JSON.parse(raw).method !== "initialize") process.exit(9);
      started();
      client.close();
    });
  });
};
