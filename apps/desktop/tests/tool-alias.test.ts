import { expect, it, vi } from "vitest";
import type { ToolCall } from "@anypal/contracts";
import { ToolExecutor, ToolRegistry } from "@anypal/tool-runtime";
const context = {
  sessionId: "s",
  runId: "r",
  signal: new AbortController().signal,
};
function fixture() {
  const registry = new ToolRegistry();
  const run = vi.fn(async () => ({ ok: true }));
  const register = (id: string) =>
    registry.register("browser", {
      definition: {
        id,
        title: id,
        description: id,
        requiredPermissions: [],
        inputSchema: { type: "object", additionalProperties: false },
      },
      execute: run,
    });
  register("browser_navigate");
  return { registry, run, register };
}
it("resolves legacy hyphen names to canonical underscore approval and execution identity", async () => {
  const { registry, run } = fixture();
  const approve = vi.fn(async (_call: ToolCall) => true);
  const executor = new ToolExecutor(registry, approve);
  expect(
    JSON.parse(
      await executor.execute(
        { id: "1", name: "browser-navigate", input: {} },
        context,
      ),
    ),
  ).toEqual({ ok: true });
  expect(approve.mock.calls[0]?.[0]).toMatchObject({
    name: "browser_navigate",
  });
  expect(run).toHaveBeenCalledOnce();
});
it("legacy names cannot bypass disabled tools, validation or refusals; invalid registrations fail", async () => {
  const { registry, run, register } = fixture();
  const executor = new ToolExecutor(registry, async () => false);
  await executor.execute(
    { id: "1", name: "browser_navigate", input: {} },
    context,
  );
  expect(
    await executor.execute(
      { id: "2", name: "browser-navigate", input: {} },
      context,
    ),
  ).toContain("PERMISSION_DENIED");
  registry.setEnabled("browser_navigate", false);
  const fresh = new ToolExecutor(registry, async () => true);
  expect(
    await fresh.execute(
      { id: "3", name: "browser_navigate", input: {} },
      context,
    ),
  ).toContain("disabled");
  registry.setEnabled("browser_navigate", true);
  expect(
    await fresh.execute(
      { id: "4", name: "browser_navigate", input: { bad: true } },
      context,
    ),
  ).toContain("INVALID_ARGUMENTS");
  expect(() => register("a-b_c")).toThrow("underscores");
  expect(() => register("a.b")).toThrow("underscores");
  expect(run).not.toHaveBeenCalled();
});
