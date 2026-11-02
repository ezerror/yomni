import { expect, it } from "vitest";
import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";

it("blocks a pending approved read after a concurrent refusal in its group", async () => {
  const registry = new ToolRegistry();
  let executions = 0;
  for (const id of ["first", "second"])
    registry.register("plugin", {
      definition: {
        id,
        title: id,
        description: id,
        inputSchema: { type: "object" },
        requiredPermissions: [],
        concurrency: "independent-read",
        approvalGroup: "reads",
      },
      execute: async () => {
        executions++;
        return "ok";
      },
    });
  let allow!: (value: boolean) => void;
  const pendingApproval = new Promise<boolean>((resolve) => {
    allow = resolve;
  });
  const executor = new ToolExecutor(registry, async (call) =>
    call.name === "first" ? false : pendingApproval,
  );
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  const second = executor.execute(
    { id: "2", name: "second", input: {} },
    context,
  );
  const first = await executor.execute(
    { id: "1", name: "first", input: {} },
    context,
  );
  allow(true);
  expect(JSON.parse(first).reason).toBe("user_rejected");
  expect(JSON.parse(await second).reason).toBe("user_rejected");
  expect(executions).toBe(0);
});
