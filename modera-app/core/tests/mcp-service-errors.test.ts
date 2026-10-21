import { PluginConfigStore } from "../apps/desktop/src/main/plugins/plugin-config-store";
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistry } from "@modera/agent-host";
import { McpService } from "../apps/desktop/src/main/mcp/mcp-service";

describe("McpService typed errors", () => {
  it("distinguishes missing configuration from a retryable connection failure", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-mcp-errors-"));
    const mcp = new McpService(
      new ToolRegistry(),
      new PluginConfigStore(join(root, "config.yml"), () => {
        throw new Error("No plugin parameters");
      }),
    );
    try {
      await expect(mcp.connect("missing")).rejects.toMatchObject({
        code: "NOT_FOUND",
        source: "mcp",
        retryable: false,
      });
      await mcp.save({
        id: "unavailable",
        name: "Unavailable",
        url: "http://127.0.0.1:1/mcp",
      });
      await expect(mcp.connect("unavailable")).rejects.toMatchObject({
        code: "CONNECTION_FAILED",
        source: "mcp",
        retryable: true,
      });
      expect((await mcp.list())[0]).toMatchObject({
        id: "unavailable",
        state: "error",
        tools: [],
      });
      await mcp.disconnect("unavailable");
      expect((await mcp.list())[0]).toMatchObject({
        state: "disconnected",
        enabled: false,
      });
    } finally {
      await mcp.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
