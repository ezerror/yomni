import { describe, expect, it } from "vitest";
import type { ToolContext } from "@anypal/contracts";
import type { ServiceHandle } from "@anypal/contracts/plugin";
import type { AgentToolsExecutionSnapshot } from "@anypal/contracts/agent-tools";
import { RemoteToolExecutor } from "../../../packages/plugin-sdk/src/agent-tools";

describe("Remote tool metadata", () => {
  it("detaches mutable older-owner metadata and refreshes it on a completed result", async () => {
    const tool = {
      id: "read",
      title: "Read",
      description: "Original",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
      requiredPermissions: ["pal.fs.read"],
    };
    const snapshot: AgentToolsExecutionSnapshot = {
      id: "execution",
      definitions: [tool],
      catalog: [tool],
      owners: { read: "example.tools" },
    };
    const handle = {
      call: async () => {},
      async *stream() {
        yield { type: "result", value: { ...snapshot, content: "done" } };
      },
    } as unknown as ServiceHandle;
    const context: ToolContext = {
      sessionId: "session",
      runId: "run",
      signal: new AbortController().signal,
    };
    const executor = new RemoteToolExecutor(
      handle,
      snapshot,
      context,
      { sessionId: context.sessionId },
      context.signal,
    );
    const original = executor.catalog();
    expect(original).toBe(executor.catalog());
    expect(Object.isFrozen(original[0]!.inputSchema)).toBe(true);
    expect(Object.isFrozen(tool)).toBe(false);
    tool.description = "Updated";
    expect(original[0]!.description).toBe("Original");
    await executor.execute({ id: "call", name: "read", input: {} }, context);
    expect(executor.catalog()[0]!.description).toBe("Updated");
    expect(original[0]!.description).toBe("Original");
    expect(executor.catalog()).toBe(executor.catalog());
    await executor.close();
  });
});
