import { describe, expect, it, vi } from "vitest";
import { ToolExecutor, ToolRegistry } from "@yomni/tool-runtime";
import { AgentPluginRuntime } from "@yomni/agent-host";
import type {
  PluginPermission,
  ToolContext,
  ToolHookContribution,
  ToolHookResult,
} from "@yomni/contracts";

const context = (): ToolContext => ({
  sessionId: "s",
  runId: "r",
  projectId: "p",
  signal: new AbortController().signal,
});
function fixture(
  hooks: readonly ToolHookContribution[] = [],
  approve = vi.fn(async () => true),
) {
  const registry = new ToolRegistry();
  const execute = vi.fn(async (input: unknown) => ({ input }));
  registry.register("fixture.tool", {
    definition: {
      id: "fixture_tool",
      title: "fixture",
      description: "fixture",
      requiredPermissions: [],
      inputSchema: {
        type: "object",
        required: ["value"],
        properties: { value: { type: "number" } },
        additionalProperties: false,
      },
    },
    execute,
  });
  const dispose = registry.hooks.register(
    "fixture.policy",
    hooks,
    new AbortController().signal,
    () => true,
  );
  const executor = new ToolExecutor(registry, approve, new Set());
  const run = (input: unknown = { value: 1 }, ctx = context()) =>
    executor.execute({ id: "c", name: "fixture_tool", input }, ctx);
  return { registry, execute, approve, dispose, executor, run };
}

describe("native tool guards and final result observers", () => {
  it("runs guards in order before approval and observers after the final result", async () => {
    const events: string[] = [];
    const f = fixture(
      [
        {
          id: "second",
          order: 20,
          guard: async () => {
            events.push("guard2");
            return true;
          },
        },
        {
          id: "first",
          order: 10,
          guard: async (request) => {
            events.push("guard1");
            (request.call.input as { value: number }).value = 999;
          },
          result: async (event) => {
            events.push("result");
            expect(event.content).toContain('"value":1');
          },
        },
      ],
      vi.fn(async () => {
        events.push("approval");
        return true;
      }),
    );
    expect(await f.run()).toContain('"value":1');
    expect(f.execute).toHaveBeenCalledWith({ value: 1 }, expect.anything());
    expect(events).toEqual(["guard1", "guard2", "approval", "result"]);
  });

  it("denial cannot be undone by a later allow and is delivered as a final result", async () => {
    const allow = vi.fn(async () => true);
    const observer = vi.fn(async (_event: ToolHookResult) => {});
    const f = fixture([
      {
        id: "deny",
        order: -1,
        guard: async () => "restricted",
        result: observer,
      },
      { id: "allow", guard: allow },
    ]);
    expect(await f.run()).toContain("TOOL_POLICY_DENIED");
    expect(f.approve).not.toHaveBeenCalled();
    expect(allow).not.toHaveBeenCalled();
    expect(f.execute).not.toHaveBeenCalled();
    expect(observer).toHaveBeenCalledOnce();
    expect(observer.mock.calls[0]?.[0]).toMatchObject({
      content: expect.stringContaining("restricted"),
    });
  });

  it("a passing guard never bypasses user approval", async () => {
    const observer = vi.fn(async () => {});
    const f = fixture(
      [{ id: "policy", guard: async () => true, result: observer }],
      vi.fn(async () => false),
    );
    expect(await f.run()).toContain("user_rejected");
    expect(f.execute).not.toHaveBeenCalled();
    expect(observer).toHaveBeenCalledOnce();
  });

  it("observes invalid input and unknown tools without running guards", async () => {
    const guard = vi.fn(async () => true);
    const observer = vi.fn(async () => {});
    const f = fixture([{ id: "policy", guard, result: observer }]);
    expect(await f.run({ value: "wrong" })).toContain("INVALID_ARGUMENTS");
    expect(
      await f.executor.execute(
        { id: "missing", name: "missing_tool", input: {} },
        context(),
      ),
    ).toContain("TOOL_UNAVAILABLE");
    expect(guard).not.toHaveBeenCalled();
    expect(observer).toHaveBeenCalledTimes(2);
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("observes tool failures while keeping observer failures out of model results", async () => {
    const observer = vi.fn(async (event) => {
      (event.call.input as { value: number }).value = 9;
      throw new Error("observer failed");
    });
    const f = fixture([{ id: "observer", result: observer }]);
    f.execute.mockRejectedValueOnce(new Error("execution failed"));
    const result = await f.run();
    expect(result).toContain("execution failed");
    expect(result).not.toContain("observer failed");
    expect(observer).toHaveBeenCalledOnce();
    expect(f.executor.completedCall("s", "c")?.call.input).toEqual({
      value: 1,
    });
  });

  it("filters target tools and inactive projects, and unregisters disposed hooks", async () => {
    const f = fixture();
    const guard = vi.fn(async () => false);
    f.registry.hooks.register(
      "target",
      [{ id: "only-other", toolNames: ["other_tool"], guard }],
      new AbortController().signal,
      () => true,
    );
    f.registry.hooks.register(
      "project",
      [{ id: "inactive", guard }],
      new AbortController().signal,
      (project) => project === "other",
    );
    const dispose = f.registry.hooks.register(
      "removed",
      [{ id: "gone", guard }],
      new AbortController().signal,
      () => true,
    );
    dispose();
    expect(await f.run()).not.toContain("TOOL_POLICY_DENIED");
    expect(guard).not.toHaveBeenCalled();
  });

  it("fails closed when a running guard owner is cancelled", async () => {
    const f = fixture();
    const controller = new AbortController();
    f.registry.hooks.register(
      "cancel",
      [
        {
          id: "cancel",
          guard: async () => {
            controller.abort(new Error("policy stopped"));
            await new Promise(() => {});
          },
        },
      ],
      controller.signal,
      () => true,
    );
    expect(await f.run()).toContain("policy stopped");
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("rechecks project availability after a guard resolves", async () => {
    const f = fixture();
    let enabled = true;
    f.registry.hooks.register(
      "revoked",
      [
        {
          id: "guard",
          guard: async () => {
            enabled = false;
            return true;
          },
        },
      ],
      new AbortController().signal,
      () => enabled,
    );
    expect(await f.run()).toContain("TOOL_HOOK_UNAVAILABLE");
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("does not execute a tool if its guard is disposed while approval is pending", async () => {
    let dispose = () => {};
    const f = fixture(
      [],
      vi.fn(async () => {
        dispose();
        return true;
      }),
    );
    dispose = f.registry.hooks.register(
      "revoked",
      [{ id: "guard", guard: async () => true }],
      new AbortController().signal,
      () => true,
    );
    expect(await f.run()).toContain("TOOL_HOOK_UNAVAILABLE");
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("does not allow undeclared middleware fields or duplicate local hook IDs", () => {
    const f = fixture();
    const signal = new AbortController().signal;
    expect(() =>
      f.registry.hooks.register(
        "invalid",
        [
          {
            id: "hook",
            guard: async () => true,
            pre: async () => {},
          } as ToolHookContribution,
        ],
        signal,
        () => true,
      ),
    ).toThrow("Unsupported tool hook field");
    expect(() =>
      f.registry.hooks.register(
        "duplicate",
        [
          { id: "same", guard: async () => true },
          { id: "same", guard: async () => true },
        ],
        signal,
        () => true,
      ),
    ).toThrow("duplicate");
    expect(f.registry.hooks.list("fixture_tool", context())).toHaveLength(0);
  });

  it("snapshots registrations so callbacks cannot acquire guard behavior after activation", async () => {
    const f = fixture();
    const hook: {
      id: string;
      result: () => Promise<void>;
      guard?: () => Promise<boolean>;
    } = { id: "observer", result: async () => {} };
    f.registry.hooks.register(
      "observer",
      [hook],
      new AbortController().signal,
      () => true,
    );
    hook.guard = async () => false;
    expect(await f.run()).not.toContain("TOOL_POLICY_DENIED");
    expect(f.execute).toHaveBeenCalledOnce();
  });
});

describe("tool hook plugin declarations and permissions", () => {
  async function activated(
    permissions: PluginPermission[],
    hooks: readonly ToolHookContribution[],
    declared = true,
  ) {
    const registry = new ToolRegistry();
    const runtime = new AgentPluginRuntime(
      registry,
      () => true,
      async () => "unused",
    );
    runtime.add({
      manifest: {
        declarations: {},
        apiVersion: 1,
        id: "fixture.policy",
        name: "policy",
        version: "1.0",
        main: "index.cjs",
        permissions,
        ...(declared ? { contributions: ["toolHooks"] as const } : {}),
      },
      load: async () => ({ activate: async () => ({ toolHooks: hooks }) }),
    });
    await runtime.reconcile(new Set(["fixture.policy"]));
    return { runtime, registry };
  }
  it("registers declared guards with tools.intercept and removes them on close", async () => {
    const { runtime, registry } = await activated(
      ["yomni.tools.intercept"],
      [{ id: "guard", guard: async () => true }],
    );
    expect(registry.hooks.list("fixture_tool", context())).toHaveLength(1);
    await runtime.close();
    expect(registry.hooks.list("fixture_tool", context())).toHaveLength(0);
  });
  it("rejects guards with only observer permission", async () => {
    const { runtime, registry } = await activated(
      ["yomni.runs.observe"],
      [{ id: "guard", guard: async () => true }],
    );
    expect(runtime.list()[0]).toMatchObject({ state: "error" });
    expect(registry.hooks.list("fixture_tool", context())).toHaveLength(0);
    await runtime.close();
  });
  it("accepts final result observation with runs.observe", async () => {
    const { runtime, registry } = await activated(
      ["yomni.runs.observe"],
      [{ id: "result", result: async () => {} }],
    );
    expect(registry.hooks.list("fixture_tool", context())).toHaveLength(1);
    await runtime.close();
  });
  it("requires both permissions for a mixed guard and observer", async () => {
    const hooks = [
      { id: "mixed", guard: async () => true, result: async () => {} },
    ];
    const missing = await activated(["yomni.tools.intercept"], hooks);
    expect(missing.runtime.list()[0]).toMatchObject({ state: "error" });
    expect(missing.registry.hooks.list("fixture_tool", context())).toHaveLength(
      0,
    );
    await missing.runtime.close();
    const allowed = await activated(
      ["yomni.tools.intercept", "yomni.runs.observe"],
      hooks,
    );
    expect(allowed.registry.hooks.list("fixture_tool", context())).toHaveLength(
      1,
    );
    await allowed.runtime.close();
  });
  it("rejects observers without runs.observe and undeclared toolHooks", async () => {
    for (const [permissions, declared] of [
      [[], true],
      [["yomni.tools.intercept"], false],
    ] as const) {
      const { runtime, registry } = await activated(
        [...permissions],
        [{ id: "result", result: async () => {} }],
        declared,
      );
      expect(runtime.list()[0]).toMatchObject({ state: "error" });
      expect(registry.hooks.list("fixture_tool", context())).toHaveLength(0);
      await runtime.close();
    }
  });
});
