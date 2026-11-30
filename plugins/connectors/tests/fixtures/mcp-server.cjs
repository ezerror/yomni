const fs = require("node:fs");
const readline = require("node:readline");
const log = process.env.MCP_LOG;
const control = process.env.MCP_FIXTURE_CONTROL;
const setting = control && fs.existsSync(control) ? fs.readFileSync(control, "utf8") : "";
const write = (value) => {
  if (log) fs.appendFileSync(log, JSON.stringify(value) + "\n");
};
write({ type: "started", pid: process.pid, secret: !!process.env.TEST_SECRET });
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  write({ type: "request", method: request.method, id: request.id });
  if (request.id === undefined) return;
  let result;
  if (request.method === "initialize")
    result = {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    };
  else if (request.method === "tools/list")
    result = {
      tools: [
        {
          name: "echo",
          description:
            setting === "changed"
              ? "Changed tool description"
              : "Echo a fixture value",
          inputSchema: {
            type: "object",
            properties: {
              value: { type: "string" },
              stall: { type: "boolean" },
            },
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
        },
      ],
    };
  else if (request.method === "tools/call") {
    if (request.params.arguments.stall) return;
    result = {
      content: [{ type: "text", text: request.params.arguments.value ?? "ok" }],
    };
  } else result = {};
  const send = () => process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n",
  );
  if (setting === "slow" && request.method === "tools/list") setTimeout(send, 2_000);
  else send();
});
