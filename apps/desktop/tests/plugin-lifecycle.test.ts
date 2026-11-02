import { describe, expect, it, vi } from "vitest";
import { lifecycle } from "../../../packages/plugin-host/src/lifecycle";

import { AgentPluginRuntime as PluginRuntime } from "@anypal/agent-host";
import { ToolRegistry } from "@anypal/tool-runtime";

describe("plugin lifecycle failures", () => {
  it("bounds asynchronous hooks", async () => {
    vi.useFakeTimers();
    try {
      const result = expect(
        lifecycle(new Promise(() => {}), 100),
      ).rejects.toThrow("timeout");
      await vi.advanceTimersByTimeAsync(100);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });
  it("reports cycles without evaluating either plugin", async () => {
    const load = vi.fn(async () => ({ activate: async () => {} }));
    const runtime = new PluginRuntime(
      new ToolRegistry(),
      () => true,
      async () => "storage",
    );
    for (const [id, dep] of [
      ["example.a", "example.b"],
      ["example.b", "example.a"],
    ] as const) {
      runtime.add({
        manifest: {
          declarations: {},
          apiVersion: 1,
          id,
          name: id,
          version: "1.0.0",
          permissions: [],
          main: "index.cjs",
          dependencies: [{ id: dep, version: "1.0.0" }],
        },
        load,
      });
    }
    await runtime.reconcile(new Set(["example.a", "example.b"]));
    expect(
      runtime.list().every((entry) => entry.error?.includes("Circular")),
    ).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });
});
