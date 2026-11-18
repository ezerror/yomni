import { describe, expect, it, vi } from "vitest";
import type {
  AgentRuntime,
  AgentRuntimeFactory,
  RunId,
  StartRunInput,
} from "@yomni/contracts";
import { RunAgentResolver } from "../src/run-agent-resolver";
import { HostError } from "../src/host-error";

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
  it("passes the selected public harness to the runtime factory", async () => {
    const createAgent = vi.fn<AgentRuntimeFactory>(() => runtime);
    const resolver = new RunAgentResolver(
      undefined,
      createAgent,
      vi.fn() as never,
    );
    await resolver.resolve(
      { id: "profile", models: ["model"] } as never,
      {
        ...input,
        selection: { ...input.selection, harness: "example.pi.runtime" },
      },
      runId,
      async () => [],
    );
    expect(createAgent.mock.calls[0]).toHaveLength(2);
    expect(createAgent.mock.calls[0]![1]).toBe("example.pi.runtime");
    expect(createAgent.mock.calls[0]![0].externalToolsAllowed).toBe(true);
  });
  it.each([
    [undefined, undefined, "example.service.run"],
    [undefined, "example.model.run", "example.model.run"],
    ["example.session.run", "example.model.run", "example.session.run"],
  ])(
    "uses the session, model and service engine in priority order",
    async (session, model, expected) => {
      const createAgent = vi.fn<AgentRuntimeFactory>(() => runtime);
      const resolver = new RunAgentResolver(
        undefined,
        createAgent,
        vi.fn() as never,
      );
      await resolver.resolve(
        {
          id: "profile",
          models: ["model"],
          defaultHarness: "example.service.run",
          modelConfigurations: { model: { defaultHarness: model } },
        } as never,
        { ...input, selection: { ...input.selection, harness: session } },
        runId,
        async () => [],
      );
      expect(createAgent.mock.calls[0]?.[1]).toBe(expected);
    },
  );
  it.each(["default", "goal"] as const)(
    "preserves selected tool execution and discovery in %s mode",
    async (mode) => {
      const selected = {
        definitions: () => [
          {
            id: "read_fixture",
            title: "Read",
            description: "Read fixture",
            inputSchema: { type: "object" },
            requiredPermissions: [],
          },
        ],
        execute: vi.fn(async () => "fixture result"),
        title: (name: string) => name,
        completedCall: () => undefined,
      };
      const createAgent = vi.fn(
        (_dependencies: import("@yomni/contracts").AgentRuntimeDependencies) =>
          runtime,
      );
      const resolver = new RunAgentResolver(
        undefined,
        createAgent,
        vi.fn() as never,
      );
      const limits = { maxSteps: 12 };
      await resolver.resolve(
        { id: "profile", models: ["model"] } as never,
        { ...input, executionMode: mode },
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
          team: true,
        },
      );
      const dependencies = createAgent.mock.calls[0]![0];
      expect(dependencies.externalToolsAllowed).toBe(false);
      const context = {
        projectId: input.projectId,
        sessionId: input.sessionId,
        runId,
        signal: new AbortController().signal,
      };
      expect(
        dependencies.executor!.definitions(context).map((tool) => tool.id),
      ).toEqual(["yomni_tool_search", "yomni_tool_call"]);
      const found = JSON.parse(
        await dependencies.executor!.execute(
          {
            id: "search",
            name: "yomni_tool_search",
            input: { query: "read_fixture" },
          },
          context,
        ),
      );
      expect(found.tools.map((tool: { name: string }) => tool.name)).toEqual([
        "read_fixture",
      ]);
      const call = { id: "read", name: "read_fixture", input: {} };
      expect(await dependencies.executor!.execute(call, context)).toBe(
        "fixture result",
      );
      expect(selected.execute).toHaveBeenCalledWith(
        call,
        context,
        undefined,
        undefined,
      );
      expect(dependencies.limits).toBe(limits);
      const sections = await dependencies.collectPromptSections!({} as never);
      expect(sections.some((section) => section.id === "execution-mode")).toBe(
        mode === "goal",
      );
    },
  );
  it("adds team coordination only to selected teams, including saved legacy role instructions", async () => {
    for (const [primary, team] of [
      [true, true],
      [true, false],
      [false, true],
    ] as const) {
      const createAgent = vi.fn(
        (_dependencies: import("@yomni/contracts").AgentRuntimeDependencies) =>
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
        .calls[0]![0] as unknown as import("@yomni/contracts").AgentRuntimeDependencies;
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
        requiredPermissions: ["yomni.fs.read"],
      },
      {
        id: "write",
        concurrency: "independent-read",
        requiredPermissions: ["yomni.fs.write"],
      },
      {
        id: "command",
        concurrency: "independent-read",
        requiredPermissions: ["yomni.process.spawn"],
      },
      { id: "question", executionKind: "interaction", requiredPermissions: [] },
      { id: "delegate", requiredPermissions: [] },
      { id: "web_search", requiredPermissions: ["yomni.network.fetch"] },
      { id: "notify", requiredPermissions: ["yomni.notifications.show"] },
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
