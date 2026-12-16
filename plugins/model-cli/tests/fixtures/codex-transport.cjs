const { writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { WebSocketServer } = require("ws");
const { MODE: mode, MARK: mark } = process.env;
const markReady = () => writeFileSync(mark, String(process.pid));
const unicode = "C:/项目/rené/📚/记录.jsonl";
if (mode === "silent") {
  markReady();
  setInterval(() => {}, 5000);
} else if (mode === "remote") {
  createInterface({ input: process.stdin }).on("line", (raw) => {
    const req = JSON.parse(raw);
    const reply =
      req.type === "control_request"
        ? {
            type: "control_response",
            response: {
              subtype: "success",
              request_id: req.request_id,
              response: { value: unicode },
            },
          }
        : { jsonrpc: "2.0", id: req.id, result: { value: unicode } };
    const deadline = setTimeout(() => process.exit(3), 1500);
    process.stderr.write("test log\n".repeat(400000), () => {
      clearTimeout(deadline);
      process.stdout.write(JSON.stringify(reply) + "\n");
    });
  });
} else if (process.argv.includes("--listen")) {
  let connections = 0;
  let initialize = 0;
  const state = () => writeFileSync(mark + ".json", JSON.stringify({ connections, initialize }));
  if (mode === "exit-before-listen") {
    markReady();
    process.exit(7);
  }
  const verifyClient = ({ req }, done) => {
    connections++;
    state();
    if (mode === "rejected") return done(false, 403, "PRIVATE");
    if (mode === "reset" || (mode === "reset-twice" && connections <= 2)) {
      req.socket.destroy();
      return;
    }
    if (mode === "blocked") return;
    done(true);
  };
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, verifyClient }, () => {
    if (["reset", "rejected", "blocked"].includes(mode)) markReady();
    const stream = mode === "endpoint-stderr" ? process.stderr : process.stdout;
    stream.write(
      "listening on: ws://127.0.0.1:" + server.address().port + "\n",
    );
  });
  server.on("connection", (ws) =>
    ws.on("message", (raw) => {
      const req = JSON.parse(raw);
      const answer = (result) =>
        ws.send(JSON.stringify({ id: req.id, result }));
      if (req.method === "initialize") {
        markReady();
        initialize++;
        state();
        if (mode === "init-closed") return ws.close();
        if (mode === "stalled") {
          setTimeout(() => ws.close(), 1600);
          return;
        }
        if (mode.startsWith("endpoint-")) {
          const timer = setTimeout(() => ws.close(), 1600);
          process.stderr.write("test log\n".repeat(400000), () => {
            clearTimeout(timer);
            answer({});
          });
          return;
        }
        answer({});
      } else if (req.method === "interleave") {
        for (const value of [
          { id: String(req.id), result: "string" },
          { id: req.id, method: false, result: "not a response" },
          { method: ["turn/completed"] },
          { id: {}, method: "turn/completed" },
          { id: req.id, method: "approval" },
          { id: String(req.id), method: "approval" },
          { method: "turn/completed" },
        ]) ws.send(JSON.stringify(value));
        answer(unicode);
      } else if (req.method === "echo") answer(unicode);
    }),
  );
} else {
  createInterface({ input: process.stdin }).on("line", (raw) => {
    const req = JSON.parse(raw);
    if (req.method === "hang") {
      markReady();
      return;
    }
    if (req.method === "echo") {
      const data = Buffer.from(
        JSON.stringify({ id: req.id, result: unicode }) + "\r\n",
      );
      const offset = data.indexOf(Buffer.from("📚")) + 1;
      process.stdout.write(data.subarray(0, offset));
      setTimeout(() => process.stdout.write(data.subarray(offset)), 8);
    }
  });
}
