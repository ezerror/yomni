import { describe, expect, it, vi } from "vitest";
import type { AgentRuntime, RunId, StartRunInput } from "@anypal/contracts";
import { RunAgentResolver } from "../src/main/services/run-agent-resolver";
import { HostError } from "../src/main/infrastructure/host-error";

const runId = "run" as RunId;
const input = {
  sessionId: "session",
  projectId: "project",
  content: "hello",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium",
  },
} as StartRunInput;
const runtime = { async *run() {} } satisfies AgentRuntime;

describe("RunAgentResolver", () => {
  it.each([false, true])(
    "enforces Plan around the selected executor and tracks approval (team=%s)",
    async (team) => {
      const tool = (id: string) => ({
        id,
        title: id,
        description: id,
        inputSchema: {},
        requiredPermissions: [],
      });
      const execute = vi.fn(async (call: { name: string }) =>
        call.name === "approve_plan"
          ? JSON.stringify({ approved: true })
          : "done",
      );
      const selected = {
        definitions: () => [
          tool("filesystem_read"),
          tool("filesystem_create"),
          tool("approve_plan"),
          tool("delegate"),
        ],
        execute,
        title: (name: string) => name,
        completedCall: () => undefined,
      };
      const baseExecute = vi.fn();
      const createAgent = vi.fn(
        (_deps: import("@anypal/contracts").AgentRuntimeDependencies) =>
          runtime,
      );
      const resolver = new RunAgentResolver(
        undefined,
        createAgent,
        vi.fn() as never,
        undefined,
        undefined,
        undefined,
        { ...selected, execute: baseExecute } as never,
      );
      const limits = { maxSteps: 12 };
      await resolver.resolve(
        { id: "profile", models: ["model"] } as never,
        { ...input, executionMode: "plan" },
        runId,
        async () => [],
        {
          execution: {
            prompt: "Implement",
            toolIds: [],
            selection: input.selection,
            limits,
          },
          executor: selected,
          primary: true,
          team,
        },
      );
      const dependencies = createAgent.mock.calls[0]![0];
      const executor = dependencies.executor!;
      const context = {
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId,
        signal: new AbortController().signal,
      };
      expect(executor.definitions(context).map((tool) => tool.id)).toEqual([
        "filesystem_read",
        "approve_plan",
      ]);
      for (const name of ["filesystem_create", "delegate"])
        await expect(
          executor.execute({ id: name, name, input: {} }, context),
        ).rejects.toThrow("plan mode");
      expect(execute).not.toHaveBeenCalled();
      await executor.execute(
        { id: "approval", name: "approve_plan", input: {} },
        context,
      );
      expect(executor.definitions(context).map((tool) => tool.id)).toContain(
        "filesystem_create",
      );
      await executor.execute(
        { id: "write", name: "filesystem_create", input: {} },
        context,
      );
      expect(execute).toHaveBeenCalledTimes(2);
      expect(baseExecute).not.toHaveBeenCalled();
      expect(dependencies.limits).toBe(limits);
      expect(
        (await dependencies.collectPromptSections!({} as never)).find(
          (section) => section.id === "execution-mode",
        )?.text,
      ).toContain("Implement it now");
    },
  );
  it("adds team coordination only to selected teams, including saved legacy role instructions", async () => {
    for (const [primary, team] of [
      [true, true],
      [true, false],
      [false, true],
    ] as const) {
      const createAgent = vi.fn(
        (_dependencies: import("@anypal/contracts").AgentRuntimeDependencies) =>
          runtime,
      );
      const resolver = new RunAgentResolver(
        undefined,
        createAgent,
        vi.fn() as never,
      );
      await resolver.resolve(
        { id: "profile", models: ["model"] } as never,
        input,
        runId,
        async () => [],
        {
          execution: {
            prompt: "简单任务可直接完成。",
            toolIds: [],
            selection: input.selection,
            limits: {},
          },
          executor: {} as never,
          primary,
          team,
        },
      );
      const dependencies = createAgent.mock
        .calls[0]![0] as unknown as import("@anypal/contracts").AgentRuntimeDependencies;
      const sections = await dependencies.collectPromptSections!({} as never);
      const policy = sections.find((section) => section.id === "selected-team");
      expect(!!policy).toBe(primary && team);
      if (policy) {
        expect(policy.text).toContain("actually delegate");
        expect(policy.text).toContain("read-only member");
        expect(policy.text).toContain(
          "user request to work without delegation",
        );
      }
      expect(dependencies.limits).toEqual({});
    }
  });
  it("skips change capture only for known read tools without write or command permissions", () => {
    const definitions = [
      {
        id: "read",
        concurrency: "independent-read",
        requiredPermissions: ["pal.fs.read"],
      },
      {
        id: "write",
        concurrency: "independent-read",
        requiredPermissions: ["pal.fs.write"],
      },
      {
        id: "command",
        concurrency: "independent-read",
        requiredPermissions: ["pal.process.spawn"],
      },
      { id: "question", executionKind: "interaction", requiredPermissions: [] },
      { id: "delegate", requiredPermissions: [] },
      { id: "web_search", requiredPermissions: ["pal.network.fetch"] },
      { id: "notify", requiredPermissions: ["pal.notifications.show"] },
    ];
    const resolver = new RunAgentResolver(
      undefined,
      vi.fn() as never,
      vi.fn() as never,
      undefined,
      undefined,
      undefined,
      {
        definitions: () => definitions,
        hasWorkspaceEffects: () => undefined,
      } as never,
    );
    const context = {
      sessionId: "s",
      runId: "r",
      signal: new AbortController().signal,
    };
    expect(resolver.isReadOnlyTool("read", context)).toBe(true);
    expect(resolver.isReadOnlyTool("question", context)).toBe(true);
    for (const name of ["write", "command", "delegate", "unknown"])
      expect(resolver.isReadOnlyTool(name, context)).toBe(false);
    for (const name of ["read", "question", "delegate", "web-search", "notify"])
      expect(resolver.requiresWorkspaceCapture(name, context)).toBe(false);
    for (const name of ["write", "command", "unknown"])
      expect(resolver.requiresWorkspaceCapture(name, context)).toBe(true);
  });
  it("uses the external runtime without constructing a second in-process Agent", async () => {
    const external = vi.fn(async () => runtime);
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      { runtime: external } as never,
      createAgent,
      createAdapter as never,
    );
    const profile = { id: "profile", connection: { kind: "agent" } } as never;
    expect(await resolver.resolve(profile, input, runId, async () => [])).toBe(
      runtime,
    );
    expect(external).toHaveBeenCalledWith("profile", input);
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("composes the configured provider with its model and live input port", async () => {
    const createAgent = vi.fn(() => runtime);
    const adapter = { async *stream() {} };
    const createAdapter = vi.fn(() => adapter);
    const takeInput = vi.fn(async () => []);
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    const profile = { id: "profile", models: ["model"] } as never;
    expect(await resolver.resolve(profile, input, runId, takeInput)).toBe(
      runtime,
    );
    expect(createAdapter).toHaveBeenCalledWith(profile, input);
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ model: adapter, takeInput }),
    );
  });

  it("does not silently route an external Agent profile through an API model", async () => {
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    const failure = await resolver
      .resolve(
        { id: "profile", connection: { kind: "agent" } } as never,
        input,
        runId,
        async () => [],
      )
      .catch((error) => error);
    expect(failure).toBeInstanceOf(HostError);
    expect(failure).toMatchObject({
      code: "CONNECTION_FAILED",
      source: "run-agent",
    });
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });

  it("fails closed for an unrecognized connection kind", async () => {
    const createAgent = vi.fn(() => runtime);
    const createAdapter = vi.fn();
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      createAdapter as never,
    );
    await expect(
      resolver.resolve(
        { id: "profile", connection: { kind: "future" } } as never,
        input,
        runId,
        async () => [],
      ),
    ).rejects.toMatchObject({ code: "INVALID_STATE", source: "run-agent" });
    expect(createAgent).not.toHaveBeenCalled();
    expect(createAdapter).not.toHaveBeenCalled();
  });
});
