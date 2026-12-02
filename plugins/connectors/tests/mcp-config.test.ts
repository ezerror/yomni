import { expect, it } from "vitest";
import { parseMcpSource, validateMcpConfig } from "../src/mcp-config";

it("validates transport and credential boundaries before opening any resource", () => {
  for (const input of [
    {
      name: "invalid",
      url: "https://example.test/mcp",
      oauth: { callbackPort: 6000 },
    },
    { name: "invalid", url: "https://user:secret@example.test/mcp" },
    { name: "invalid", url: "file:///private" },
    { name: "invalid", url: "https://example.test/mcp#fragment" },
    {
      name: "invalid",
      url: "https://example.test/mcp",
      oauth: {},
      headers: { Authorization: "Bearer key" },
    },
    {
      name: "invalid",
      url: "https://example.test/mcp",
      headers: { Authorization: "key\r\nOther: value" },
    },
    {
      name: "invalid",
      transport: "stdio",
      command: "node",
      url: "https://example.test/mcp",
    },
  ])
    expect(() => validateMcpConfig(input)).toThrow();
  expect(
    validateMcpConfig({
      name: "local",
      command: "node",
      args: ["safe separate argument"],
      env: { TOKEN: "private" },
    }),
  ).toMatchObject({ transport: "stdio" });
});
it("parses external MCP configuration formats with independent disabled state", () => {
  expect(
    parseMcpSource(
      JSON.stringify({
        mcpServers: {
          remote: {
            type: "streamable-http",
            url: "https://example.test/mcp",
            disabled: true,
          },
          local: { command: "node", args: ["server.cjs"] },
        },
      }),
    ),
  ).toMatchObject([
    { name: "remote", transport: "http", enabled: false },
    { name: "local", transport: "stdio" },
  ]);
  expect(parseMcpSource("https://example.test/mcp")).toHaveLength(1);
  expect(() =>
    parseMcpSource(
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 101 }, (_, i) => [
            String(i),
            { url: "https://example.test/mcp" },
          ]),
        ),
      ),
    ),
  ).toThrow("1–100");
});

it("imports UTF-8 JSON with or without a leading BOM", () => {
  const source = JSON.stringify({
    mcpServers: {
      local: {
        command: "node",
        args: ["server.cjs", "keep\uFEFFthis"],
        disabled: true,
      },
    },
  });
  const expected = [
    {
      name: "local",
      command: "node",
      args: ["server.cjs", "keep\uFEFFthis"],
      transport: "stdio",
      enabled: false,
    },
  ];

  expect(parseMcpSource(source)).toEqual(expected);
  expect(parseMcpSource(`\uFEFF${source}`)).toEqual(expected);
});

it("rejects malformed JSON with or without a leading BOM", () => {
  expect(() => parseMcpSource('{"mcpServers":')).toThrow(SyntaxError);
  expect(() => parseMcpSource('\uFEFF{"mcpServers":')).toThrow(SyntaxError);
});

it("imports stdio and authenticated HTTP without discarding fields", () => {
  const [local, remote] = parseMcpSource(
    JSON.stringify({
      mcpServers: {
        local: {
          command: "npx",
          args: ["-y", "server"],
          env: { TOKEN: "test" },
        },
        remote: {
          url: "https://example.com/mcp?region=test",
          headers: { Authorization: "Bearer test" },
        },
      },
    }),
  );
  expect(local).toMatchObject({
    transport: "stdio",
    command: "npx",
    args: ["-y", "server"],
    env: { TOKEN: "test" },
  });
  expect(remote).toMatchObject({
    transport: "http",
    headers: { Authorization: "Bearer test" },
  });
});
it("rejects incompatible transports and malformed fields instead of dropping them", () => {
  for (const config of [
    { command: "npx", url: "https://example.com/mcp" },
    { command: "npx", args: "server" },
    { url: "https://example.com/mcp", oauth: { callbackPort: 0 } },
    { url: "https://example.com/mcp", startupTimeoutMs: 0 },
    { type: "unknown", url: "https://example.com/sse" },
  ])
    expect(() =>
      parseMcpSource(JSON.stringify({ mcpServers: { test: config } })),
    ).toThrow();
});
