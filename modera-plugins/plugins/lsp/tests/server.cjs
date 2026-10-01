let buffer = Buffer.alloc(0);
const send = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const frame = Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ]);
  process.stdout.write(frame.subarray(0, 11));
  process.stdout.write(frame.subarray(11));
};
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(
      /Content-Length: (\d+)/.exec(buffer.subarray(0, end).toString())[1],
    );
    if (buffer.length < end + 4 + length) return;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length));
    buffer = buffer.subarray(end + 4 + length);
    if (message.method === "initialize")
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          capabilities: {
            positionEncoding: "utf-16",
            hoverProvider: true,
            definitionProvider: true,
            referencesProvider: true,
            documentSymbolProvider: true,
          },
        },
      });
    else if (
      message.method === "textDocument/didOpen" ||
      message.method === "textDocument/didChange"
    ) {
      const { uri, version } = message.params.textDocument;
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri,
          version: version - 1,
          diagnostics: [{ message: "stale" }],
        },
      });
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, version, diagnostics: [{ message: "current" }] },
      });
    } else if (message.method === "textDocument/hover")
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: { contents: "hover", position: message.params.position },
      });
    else if (message.method === "broken")
      process.stdout.write("Content-Length: 99999999\r\n\r\n");
    else if (message.method === "wait") {
      /* timeout/cancellation fixture */
    } else if (message.id !== undefined)
      send({ jsonrpc: "2.0", id: message.id, result: [] });
  }
});
