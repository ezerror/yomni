import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { extensionOwnerFixture } from "./fixtures/extension-owner";
it("installs MCP JSON through model tools, invokes it, deduplicates it and reconnects on restart", async () => {
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    if (request.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "test", version: "1" },
          }
        : request.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: `verified-${++calls}` }] };
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const root = await mkdtemp(join(tmpdir(), "df-mcp-install-"));
  const h = await extensionOwnerFixture(root);
  const mcp = h.mcp;
  const conversation = await h.conversations.create("p");
  const executor = { execute: h.invoke };
  const context = {
    projectId: "p",
    sessionId: conversation.id,
    runId: "r",
    signal: new AbortController().signal,
  };

  try {
    const source = JSON.stringify({
      mcpServers: {
        demo: {
          url: `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`,
        },
      },
    });
    const resolve = async (id: string) =>
      JSON.parse(
        await executor.execute(
          {
            id,
            name: "extensions_manage",
            input: { action: "resolve", kind: "mcp", source },
          },
          context,
        ),
      );
    const resolved = await resolve("resolve");
    const install = async (planId: string, id: string) =>
      JSON.parse(
        await executor.execute(
          {
            id,
            name: "extensions_manage",
            input: { action: "install", planId },
          },
          context,
        ),
      );
    const result = await install(resolved.plans[0].id, "install");
    expect(result.server, JSON.stringify(result)).toMatchObject({
      state: "connected",
      tools: ["echo"],
    });
    await h.manager.setApprovalMode("full");
    const remoteExecutor = await h.manager.openExecutor(context);
    try {
      const tool = remoteExecutor
        .catalog()
        .find((tool) => tool.id.startsWith("mcp_"))!;
      expect(
        await remoteExecutor.execute(
          { id: "echo", name: tool.id, input: {} },
          context,
        ),
      ).toContain("verified-1");
    } finally {
      await remoteExecutor.close();
    }
    await h.restart(["yomni.connectors"]);
    expect((await mcp.list())[0]?.state).toBe("connected");
    await mcp.disconnect(result.server.id);
    await h.restart(["yomni.connectors"]);
    expect((await mcp.list())[0]?.state).toBe("disconnected");
    expect(
      (await install((await resolve("again")).plans[0].id, "duplicate")).status,
    ).toBe("already_installed");
    expect(await mcp.list()).toHaveLength(1);
    const badPlan = JSON.parse(
      await h.invoke(
        {
          id: "bad-resolve",
          name: "extensions_manage",
          input: {
            action: "resolve",
            kind: "mcp",
            source: "http://127.0.0.1:1/mcp",
          },
        },
        context,
      ),
    ) as { plans: { id: string }[] };
    expect(
      JSON.parse(
        await h.invoke(
          {
            id: "bad-install",
            name: "extensions_manage",
            input: { action: "install", planId: badPlan.plans[0]!.id },
          },
          context,
        ),
      ),
    ).toHaveProperty("error");
    expect(await mcp.list()).toHaveLength(1);
  } finally {
    await h.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
