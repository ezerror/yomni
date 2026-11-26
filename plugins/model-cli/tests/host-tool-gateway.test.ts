import type {
  AgentEvent,
  ModelRequest,
  RunId,
  SessionId,
} from "@yomni/contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexRpc } from "../src/adapters/codex-rpc";
import { HostToolGateway } from "../src/protocols/host-tool-gateway";

it("authorizes discovery, commits the tool intent before execution, and returns a single scoped result", async () => {
  const request: ModelRequest = {
    signal: AbortSignal.timeout(5000),
    sessionId: "session" as SessionId,
    runId: "run" as RunId,
    projectId: "test-project",
    tools: [],
    messages: [
      { id: "user", role: "user", content: "Search this", createdAt: "" },
    ],
  };
  const execute = vi.fn(async () => "Search result");
  let enabled = true;
  const gateway = new HostToolGateway(request, {
    definitions: () =>
      enabled
        ? [
            {
              id: "web_search",
              title: "Web search",
              description: "Search the web",
              inputSchema: { type: "object" },
              requiredPermissions: [],
            },
          ]
        : [],
    execute,
    title: (name) => name,
    completedCall: () => undefined,
  });
  const { url, token } = await gateway.open();
  const send = (
    id: number,
    method: string,
    params = {},
    authorization = `Bearer ${token}`,
  ) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
  let finishNative!: (event: IteratorResult<AgentEvent>) => void;
  const native = new Promise<IteratorResult<AgentEvent>>((resolve) => {
    finishNative = resolve;
  });
  const events = gateway.merge(() => native)[Symbol.asyncIterator]();
  try {
    expect((await send(1, "tools/list", {}, "Bearer other-run")).status).toBe(
      401,
    );
    expect(await (await send(1, "tools/list")).json()).toMatchObject({
      result: {
        tools: [{ name: "web_search", inputSchema: { type: "object" } }],
      },
    });
    const params = { name: "web_search", arguments: { query: "hello" } };
    const reply = send(2, "tools/call", params);
    const retry = send(2, "tools/call", params);
    expect((await events.next()).value).toMatchObject({
      type: "tool-round-prepared",
      preserveDraft: true,
      assistant: {
        toolCalls: [{ name: "web_search", executionOrigin: "yomni-plugin" }],
      },
    });
    expect((await events.next()).value).toMatchObject({ type: "tool-started" });
    expect(execute).not.toHaveBeenCalled();
    expect((await events.next()).value).toMatchObject({
      type: "tool-finished",
      message: { content: "Search result" },
    });
    expect((await events.next()).value).toMatchObject({
      type: "messages",
      preserveDraft: true,
      messages: [{ toolCalls: [{ executionOrigin: "yomni-plugin" }] }, {}],
    });
    finishNative({ done: true, value: undefined });
    expect((await events.next()).done).toBe(true);
    for (const response of await Promise.all([reply, retry]))
      expect(await response.json()).toMatchObject({
        result: { content: [{ text: "Search result" }] },
      });
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "web_search",
        input: { query: "hello" },
      }),
      expect.objectContaining({
        sessionId: request.sessionId,
        runId: request.runId,
        projectId: request.projectId,
        userMessage: { id: "user", text: "Search this" },
      }),
      undefined,
      undefined,
    );
    enabled = false;
    expect(await (await send(3, "tools/list")).json()).toMatchObject({
      result: { tools: [] },
    });
    expect(await (await send(4, "tools/call", params)).json()).toMatchObject({
      result: { isError: true },
    });
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    gateway.close();
    await events.return?.();
  }
});

const codex = process.env.YOMNI_TEST_CODEX_BINARY;
it.runIf(codex)(
  "registers the host search tool with the real Codex app-server",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "yomni-codex-mcp-"));
    const gateway = new HostToolGateway(
      {
        sessionId: "session" as SessionId,
        runId: "run" as RunId,
        tools: [],
        messages: [],
        signal: AbortSignal.timeout(20_000),
      },
      {
        definitions: () => [
          {
            id: "web_search",
            title: "Web search",
            description: "Search provider",
            inputSchema: { type: "object" },
            requiredPermissions: [],
          },
        ],
        execute: async () => "",
        title: (id) => id,
        completedCall: () => undefined,
      },
    );
    let rpc: CodexRpc | undefined;
    try {
      const endpoint = await gateway.open();
      rpc = new CodexRpc(codex!, home, home, undefined, endpoint);
      await rpc.initialize();
      const response = await rpc.request("mcpServerStatus/list", {
        serverName: "yomni",
        detail: "toolsAndAuthOnly",
      });
      expect(response).toMatchObject({
        data: [
          { name: "yomni", tools: { web_search: { name: "web_search" } } },
        ],
      });
    } finally {
      rpc?.close();
      await rpc?.waitForExit();
      gateway.close();
      await rm(home, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  },
  30_000,
);
