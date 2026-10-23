import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import type { ModelRequest } from "@modera/contracts";
import type {
  AgentRpc,
  RpcMessage,
} from "../apps/desktop/src/main/connections/transport/stdio-rpc";
import { AcpClient } from "../apps/desktop/src/main/connections/protocols/acp-client";
import { acpMcpServers } from "../apps/desktop/src/main/connections/protocols/acp-mcp";

it("maps enabled MCP servers only to advertised ACP transports", () => {
  const servers = [
    { id: "a", name: "tools", url: "https://example.test/mcp", enabled: true },
    { id: "b", name: "old", url: "https://example.test/sse", enabled: true },
    { id: "c", name: "off", url: "https://example.test/mcp", enabled: false },
  ];
  expect(
    acpMcpServers(
      {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true } },
      },
      servers,
    ),
  ).toEqual([
    {
      type: "http",
      name: "tools",
      url: "https://example.test/mcp",
      headers: [],
    },
  ]);
});

it("forwards ACP v1 stdio fields and rejects an unrepresentable cwd", () => {
  const local = {
    id: "local",
    name: "Local",
    transport: "stdio" as const,
    command: "npx",
    args: ["server"],
    env: { TOKEN: "value" },
    enabled: true,
  };
  expect(acpMcpServers({ protocolVersion: 1 }, [local])).toEqual([
    {
      name: "Local",
      command: "npx",
      args: ["server"],
      env: [{ name: "TOKEN", value: "value" }],
    },
  ]);
  expect(() =>
    acpMcpServers(
      { protocolVersion: 1 },
      [{ ...local, cwd: join(tmpdir(), "other") }],
      tmpdir(),
    ),
  ).toThrow("working directory");
  expect(
    acpMcpServers(
      { protocolVersion: 1 },
      [{ ...local, cwd: tmpdir() }],
      tmpdir(),
    ),
  ).toHaveLength(1);
  expect(
    acpMcpServers({ protocolVersion: 1 }, [{ ...local, enabled: false }]),
  ).toEqual([]);
  expect(
    acpMcpServers(
      {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true } },
      },
      [
        {
          id: "http",
          name: "HTTP",
          transport: "http",
          url: "https://example.test/sse",
          enabled: true,
        },
      ],
    )[0],
  ).toMatchObject({ type: "http" });
});

it("serves ACP file and terminal requests inside the project", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-acp-client-"));
  const outside = join(dirname(root), `${basename(root)}-outside.txt`);
  const replies: unknown[] = [];
  const errors: string[] = [];
  const rpc = {
    reply(_id: unknown, result: unknown) {
      replies.push(result);
    },
    reject(_id: unknown, message: string) {
      errors.push(message);
    },
  } as AgentRpc;
  const request = {
    sessionId: "local",
    signal: new AbortController().signal,
    workspacePath: root,
  } as ModelRequest;
  const client = new AcpClient(
    root,
    {
      load: async () => undefined,
      save: async () => {},
      approve: async () => true,
    },
    request,
  );
  const call = (method: string, params: object) =>
    client.handle(
      rpc,
      {
        id: replies.length + errors.length + 1,
        method,
        params: { sessionId: "remote", ...params },
      } as RpcMessage,
      "remote",
    );
  try {
    const file = join(root, "note.txt");
    await writeFile(file, "first\nsecond\nthird");
    await call("fs/read_text_file", { path: file, line: 2, limit: 1 });
    expect(replies.at(-1)).toEqual({ content: "second" });
    await call("fs/write_text_file", { path: file, content: "updated" });
    expect(await readFile(file, "utf8")).toBe("updated");
    await writeFile(outside, "private");
    await call("fs/read_text_file", { path: outside });
    expect(errors.at(-1)).toContain("outside the workspace");

    await call("terminal/create", {
      command: process.execPath,
      args: ["-e", "process.stdout.write('ready')"],
      cwd: root,
    });
    const terminalId = (replies.at(-1) as { terminalId: string }).terminalId;
    await call("terminal/wait_for_exit", { terminalId });
    expect(replies.at(-1)).toEqual({ exitCode: 0, signal: null });
    await call("terminal/output", { terminalId });
    expect(replies.at(-1)).toMatchObject({ output: "ready", truncated: false });
    await call("terminal/release", { terminalId });
  } finally {
    client.close();
    await rm(outside, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});
