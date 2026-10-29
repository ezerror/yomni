import { describe, expect, it } from "vitest";
import type {
  PluginContext,
  PluginSchedulingApi,
  ScheduledRunTarget,
  ScheduledTaskSource,
} from "@anypal/contracts";
import {
  buildNodePrompt,
  evaluateCondition,
  normalizeGraph as normalizeWorkflowGraph,
  selectConditionBranch,
  validateContextMode,
} from "./graph";
import { WorkflowRunner } from "./runner";
import type { FlowRecord, WorkflowStore } from "./store";

const workflowOptions = async () => ({
  conversations: [],
  models: [
    {
      profileId: "profile",
      name: "Profile",
      models: ["model"],
      efforts: { model: ["medium" as const] },
      defaultEfforts: { model: "medium" as const },
    },
  ],
});

// Existing graph scenarios describe tasks; this fixture supplies their explicit manual root.
function normalizeGraph(value: unknown) {
  const raw = value as {
    nodes: Record<string, unknown>[];
    edges?: Record<string, unknown>[];
    title?: string;
  };
  if (raw.nodes.some((node) => node.kind === "trigger"))
    return normalizeWorkflowGraph(raw);
  const incoming = new Set([
    ...(raw.edges ?? []).map((edge) => edge.target),
    ...raw.nodes
      .filter((node) => Array.isArray(node.dependsOn) && node.dependsOn.length)
      .map((node) => node.id),
  ]);
  return normalizeWorkflowGraph({
    ...raw,
    nodes: [
      ...raw.nodes,
      {
        id: "manual",
        label: "Manual trigger",
        kind: "trigger",
        trigger: { type: "manual" },
      },
    ],
    edges: [
      ...(raw.edges ?? []),
      ...raw.nodes
        .filter((node) => node.kind !== "condition" && !incoming.has(node.id))
        .map((node) => ({ source: "manual", target: node.id })),
    ],
  });
}

const graph = normalizeGraph({
  title: "Parallel",
  nodes: [
    { id: "a", label: "A", prompt: "First" },
    { id: "b", label: "B", prompt: "Second" },
    { id: "c", label: "C", prompt: "Combine" },
  ],
  edges: [
    { source: "a", target: "c" },
    { source: "b", target: "c" },
  ],
});

describe("workflow graph", () => {
  it("accepts node-level dependencies for progressive generation", () => {
    const graph = normalizeGraph({
      nodes: [
        {
          id: "a",
          label: "Check",
          kind: "script",
          script: { executable: "npm", args: ["test"] },
        },
        {
          id: "b",
          label: "Build",
          kind: "script",
          script: { executable: "npm", args: ["run", "build"] },
          dependsOn: [{ source: "a" }],
        },
      ],
    });
    expect(graph.edges).toEqual([
      { source: "a", target: "b", delayMs: 0 },
      { source: "manual", target: "a", delayMs: 0 },
    ]);
  });
  it("validates script commands as executable and argv", () => {
    const script = {
      id: "check",
      label: "Check",
      kind: "script",
      script: { executable: "node", args: ["--version"], timeoutMs: 5000 },
    };
    expect(
      normalizeGraph({ nodes: [script], edges: [] }).nodes[0]?.script?.args,
    ).toEqual(["--version"]);
    expect(() =>
      normalizeGraph({
        nodes: [{ ...script, script: { executable: "", args: [] } }],
        edges: [],
      }),
    ).toThrow(/程序或参数无效/);
  });
  it("requires a labeled branch and one predecessor for a condition", () => {
    const nodes = [
      {
        id: "check",
        label: "Check",
        kind: "script",
        script: { executable: "node", args: ["--version"] },
      },
      {
        id: "route",
        label: "Route",
        kind: "condition",
        condition: { field: "exitCode", operator: "equals", value: "0" },
      },
      { id: "ok", label: "OK", prompt: "Report success" },
    ];
    expect(() =>
      normalizeGraph({
        nodes,
        edges: [
          { source: "check", target: "route" },
          { source: "route", target: "ok" },
        ],
      }),
    ).toThrow(/条件或 ELSE/);
    expect(() =>
      normalizeGraph({
        nodes,
        edges: [{ source: "route", target: "ok", when: "true" }],
      }),
    ).toThrow(/一个前置节点/);
    expect(
      normalizeGraph({
        nodes,
        edges: [
          { source: "check", target: "route" },
          { source: "route", target: "ok", when: "true" },
        ],
      }).edges[1]?.when,
    ).toBe("true");
  });
  it("compares a predecessor's output without executing another agent", () => {
    expect(
      evaluateCondition(
        { field: "output", operator: "contains", value: "READY" },
        { output: "status=READY" },
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "output", operator: "notContains", value: "ERROR" },
        { output: "status=READY" },
      ),
    ).toBe(true);
    expect(
      evaluateCondition(
        { field: "output", operator: "equals", value: "READY" },
        { output: "status=READY" },
      ),
    ).toBe(false);
  });
  it("evaluates ordered IF / ELIF cases and falls back to ELSE", () => {
    const condition = {
      cases: [
        {
          id: "case-1",
          field: "output" as const,
          operator: "contains" as const,
          value: "READY",
        },
        {
          id: "case-2",
          field: "output" as const,
          operator: "contains" as const,
          value: "WARN",
        },
      ],
    };
    expect(selectConditionBranch(condition, { output: "WARN and READY" })).toBe(
      "case-1",
    );
    expect(selectConditionBranch(condition, { output: "WARN" })).toBe("case-2");
    expect(selectConditionBranch(condition, { output: "ERROR" })).toBe("else");
    const nodes = [
      { id: "source", label: "Source", prompt: "Inspect" },
      { id: "route", label: "Route", kind: "condition", condition },
      { id: "sink", label: "Sink", prompt: "Summarize" },
    ];
    const graph = normalizeGraph({
      nodes,
      edges: [
        { source: "source", target: "route" },
        { source: "route", target: "sink", when: "case-1" },
        { source: "route", target: "sink", when: "else" },
      ],
    });
    expect(graph.edges.filter((edge) => edge.source === "route")).toHaveLength(
      2,
    );
    expect(() =>
      normalizeGraph({
        nodes,
        edges: [
          { source: "source", target: "route" },
          { source: "route", target: "sink", when: "unknown" },
        ],
      }),
    ).toThrow(/已有条件/);
  });
  it("rejects cycles before any agent run", () => {
    expect(() =>
      normalizeGraph({
        ...graph,
        edges: [...graph.edges, { source: "c", target: "a" }],
      }),
    ).toThrow(/循环依赖/);
  });

  it("passes only direct predecessor handoffs", () => {
    const prompt = buildNodePrompt(
      graph,
      graph.nodes[2]!,
      new Map([
        ["a", "A result"],
        ["b", "B result"],
        ["unrelated", "secret"],
      ]),
      "handoff",
    );
    expect(prompt).toContain("A result");
    expect(prompt).toContain("B result");
    expect(prompt).not.toContain("secret");
  });

  it("preserves separate instructions and sends them with the agent prompt", () => {
    const configured = normalizeGraph({
      nodes: [
        {
          id: "writer",
          label: "Write",
          prompt: "Write the summary",
          instructions: "Use concise Chinese.",
        },
      ],
      edges: [],
    });
    expect(configured.nodes[0]?.instructions).toBe("Use concise Chinese.");
    const prompt = buildNodePrompt(
      configured,
      configured.nodes[0]!,
      new Map(),
      "handoff",
    );
    expect(prompt).toContain("Write the summary");
    expect(prompt).toContain("## 补充指令\n\nUse concise Chinese.");
  });

  it("requires exactly one manual trigger and every task to be reachable", () => {
    const trigger = {
      id: "start",
      label: "Manual",
      kind: "trigger",
      trigger: { type: "manual" },
    };
    const task = { id: "work", label: "Work", prompt: "Complete the task" };
    expect(() =>
      normalizeWorkflowGraph({ nodes: [task, { ...task, id: "other" }] }),
    ).toThrow(/exactly one/);
    expect(() =>
      normalizeWorkflowGraph({
        nodes: [trigger, { ...trigger, id: "other" }, task],
      }),
    ).toThrow(/exactly one/);
    expect(() =>
      normalizeWorkflowGraph({
        nodes: [trigger, task],
        edges: [{ source: "work", target: "start" }],
      }),
    ).toThrow(/incoming/);
    expect(() =>
      normalizeWorkflowGraph({ nodes: [trigger, task], edges: [] }),
    ).toThrow(/Connect every/);
    expect(() =>
      normalizeWorkflowGraph({
        nodes: [{ ...trigger, trigger: { type: "daily" } }, task],
      }),
    ).toThrow(/Only a manual/);
  });

  it("validates stable executor references and shared conversation consistency", () => {
    const executor = { source: "example.agents", id: "writer" };
    const configured = normalizeGraph({
      nodes: [
        { id: "a", label: "A", prompt: "Work", executor },
        {
          id: "b",
          label: "B",
          prompt: "Review",
          executor: { ...executor, id: "reviewer" },
        },
      ],
    });
    expect(configured.nodes[0]?.executor).toEqual(executor);
    expect(() => validateContextMode(configured, "shared")).toThrow(
      /same agent/,
    );
    expect(() => validateContextMode(configured, "handoff")).not.toThrow();
    expect(() =>
      normalizeGraph({
        nodes: [
          {
            id: "a",
            label: "A",
            prompt: "Work",
            executor: { source: "", id: "writer" },
          },
        ],
      }),
    ).toThrow(/available agent/);
  });
});

it.each([
  [0, "parent"],
  [2, "parent"],
  [0, ""],
] as const)(
  "runs a script through public process commands (exit %i, parent %s)",
  async (exitCode, parentSessionId) => {
    const mixed = normalizeGraph({
      nodes: [
        {
          id: "check",
          label: "Check",
          kind: "script",
          script: { executable: "node", args: ["--version"], timeoutMs: 5000 },
        },
        { id: "report", label: "Report", prompt: "Summarize the result" },
      ],
      edges: [{ source: "check", target: "report" }],
    });
    const selection = {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    };
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      workspacePath: "C:\\project",
      parentSessionId,
      graph: mixed,
      selection,
      contextMode: "none",
      status: "draft",
      nodes: { check: { status: "pending" }, report: { status: "pending" } },
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const calls: string[] = [];
    let successorPrompt = "";
    const host = {
      signal: new AbortController().signal,
      runBackground: (
        _context: unknown,
        run: (signal: AbortSignal) => Promise<void>,
      ) => {
        void run(new AbortController().signal);
      },
      command: () => ({
        execute: async (id: string, input: unknown) => {
          calls.push(id);
          if (id === "pal.process.start") {
            expect(input).toMatchObject({
              executable: "node",
              args: ["--version"],
              cwd: "C:\\project",
              scope: parentSessionId ? "session" : "project",
            });
            return { processId: "p", baseCursor: 0 };
          }
          if (id === "pal.process.read")
            return {
              status: "exited",
              nextCursor: 7,
              chunks: [{ stream: "stdout", data: "v22.0.0" }],
              hasMore: false,
              lostOutput: false,
              exit: { code: exitCode },
            };
          return {};
        },
      }),
      scheduling: {
        options: workflowOptions,
        prepare: async (target: ScheduledRunTarget) => ({
          ...target,
          sessionId: "child",
        }),
        start: async (_target: ScheduledRunTarget, prompt: string) => {
          successorPrompt = prompt;
          return { runId: "run" };
        },
        snapshot: async () => ({
          outcome: "completed",
          text: "<handoff>done</handoff>",
          tools: [],
        }),
      },
      invalidateUi() {},
    } as unknown as PluginContext;
    const store = {
      flow: () => structuredClone(record),
      async saveFlow(value: FlowRecord) {
        record = structuredClone(value);
      },
    } as unknown as WorkflowStore;
    const outcome = await new WorkflowRunner(host, store).run(
      "flow",
      host.signal,
    );
    expect(outcome.success).toBe(exitCode === 0);
    expect(calls).toEqual([
      "pal.process.start",
      "pal.process.read",
      "pal.process.release",
    ]);
    expect(record.nodes.check?.exitCode).toBe(exitCode);
    if (exitCode === 0) expect(successorPrompt).toContain("v22.0.0");
    else {
      expect(successorPrompt).toBe("");
      expect(outcome.failedNode?.nodeId).toBe("check");
      expect(outcome.resumable).toBe(true);
    }
  },
);

it.each([0, 2, null])(
  "routes on a script exit code and skips the inactive branch (exit %s)",
  async (exitCode) => {
    const routed = normalizeGraph({
      nodes: [
        {
          id: "check",
          label: "Check",
          kind: "script",
          script: {
            executable: "node",
            args: ["test.js"],
            continueOnNonZero: true,
          },
        },
        {
          id: "route",
          label: "Route",
          kind: "condition",
          condition: { field: "exitCode", operator: "equals", value: "0" },
        },
        { id: "pass", label: "Pass", prompt: "Report pass" },
        { id: "fail", label: "Fail", prompt: "Report fail" },
        { id: "join", label: "Join", prompt: "Summarize the active path" },
      ],
      edges: [
        { source: "check", target: "route" },
        { source: "route", target: "pass", when: "true" },
        { source: "route", target: "fail", when: "false" },
        { source: "pass", target: "join" },
        { source: "fail", target: "join" },
      ],
    });
    const selection = {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    };
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      workspacePath: "C:\\project",
      parentSessionId: "parent",
      graph: routed,
      selection,
      contextMode: "handoff",
      status: "draft",
      nodes: Object.fromEntries(
        routed.nodes.map((node) => [node.id, { status: "pending" }]),
      ),
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const started: string[] = [];
    const prompts = new Map<string, string>();
    const host = {
      signal: new AbortController().signal,
      runBackground: (
        _context: unknown,
        run: (signal: AbortSignal) => Promise<void>,
      ) => {
        void run(new AbortController().signal);
      },
      command: () => ({
        execute: async (id: string) =>
          id === "pal.process.start"
            ? { processId: "p", baseCursor: 0 }
            : id === "pal.process.read"
              ? {
                  status: "exited",
                  nextCursor: 1,
                  chunks: [{ stream: "stdout", data: "checked" }],
                  hasMore: false,
                  lostOutput: false,
                  exit: { code: exitCode },
                }
              : {},
      }),
      scheduling: {
        options: workflowOptions,
        prepare: async (target: ScheduledRunTarget, title: string) => ({
          ...target,
          sessionId: title,
        }),
        start: async (target: ScheduledRunTarget, prompt: string) => {
          started.push(target.sessionId);
          prompts.set(target.sessionId, prompt);
          return { runId: target.sessionId };
        },
        snapshot: async () => ({
          outcome: "completed",
          text: "<handoff>done</handoff>",
          tools: [],
        }),
      },
      invalidateUi() {},
    } as unknown as PluginContext;
    const store = {
      flow: () => structuredClone(record),
      async saveFlow(value: FlowRecord) {
        record = structuredClone(value);
      },
    } as unknown as WorkflowStore;
    const outcome = await new WorkflowRunner(host, store).run(
      "flow",
      host.signal,
    );
    if (exitCode === null) {
      expect(outcome.success).toBe(false);
      expect(record.nodes.check?.status).toBe("failed");
      expect(started).toEqual([]);
      return;
    }
    const active = exitCode === 0 ? "pass" : "fail";
    const inactive = exitCode === 0 ? "fail" : "pass";
    expect(outcome.success).toBe(true);
    expect(record.nodes.route?.branchResult).toBe(exitCode === 0);
    expect(record.nodes[active]?.status).toBe("completed");
    expect(record.nodes[inactive]?.status).toBe("skipped");
    expect(record.nodes.join?.status).toBe("completed");
    expect(started).toEqual([exitCode === 0 ? "Pass" : "Fail", "Join"]);
    expect(prompts.get(exitCode === 0 ? "Pass" : "Fail")).toContain("checked");
  },
);

it.each([
  ["READY", "ready"],
  ["WARN", "warn"],
  ["ERROR", "fallback"],
])(
  "runs only the selected ordered condition branch for %s",
  async (output, selected) => {
    const routed = normalizeGraph({
      nodes: [
        { id: "source", label: "Source", prompt: "Inspect" },
        {
          id: "route",
          label: "Route",
          kind: "condition",
          condition: {
            cases: [
              {
                id: "case-1",
                field: "output",
                operator: "contains",
                value: "READY",
              },
              {
                id: "case-2",
                field: "output",
                operator: "contains",
                value: "WARN",
              },
            ],
          },
        },
        { id: "ready", label: "Ready", prompt: "Report ready" },
        { id: "warn", label: "Warn", prompt: "Report warning" },
        { id: "fallback", label: "Fallback", prompt: "Report other" },
      ],
      edges: [
        { source: "source", target: "route" },
        { source: "route", target: "ready", when: "case-1" },
        { source: "route", target: "warn", when: "case-2" },
        { source: "route", target: "fallback", when: "else" },
      ],
    });
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      parentSessionId: "parent",
      graph: routed,
      selection: {
        profileId: "profile",
        model: "model",
        reasoningEffort: "medium",
      },
      contextMode: "handoff",
      status: "draft",
      nodes: Object.fromEntries(
        routed.nodes.map((node) => [node.id, { status: "pending" }]),
      ),
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const started: string[] = [];
    const host = {
      signal: new AbortController().signal,
      scheduling: {
        options: workflowOptions,
        prepare: async (target: ScheduledRunTarget, title: string) => ({
          ...target,
          sessionId: title,
        }),
        start: async (target: ScheduledRunTarget) => {
          started.push(target.sessionId);
          return { runId: target.sessionId };
        },
        snapshot: async (_target: ScheduledRunTarget, runId: string) => ({
          outcome: "completed",
          text: `<handoff>${runId === "Source" ? output : "done"}</handoff>`,
          tools: [],
        }),
      },
      invalidateUi() {},
    } as unknown as PluginContext;
    const store = {
      flow: () => structuredClone(record),
      async saveFlow(value: FlowRecord) {
        record = structuredClone(value);
      },
    } as unknown as WorkflowStore;
    const outcome = await new WorkflowRunner(host, store).run(
      "flow",
      host.signal,
    );
    expect(outcome.success).toBe(true);
    expect(record.nodes.route?.branchId).toBe(
      selected === "ready" ? "case-1" : selected === "warn" ? "case-2" : "else",
    );
    for (const id of ["ready", "warn", "fallback"])
      expect(record.nodes[id]?.status).toBe(
        id === selected ? "completed" : "skipped",
      );
    expect(started).toEqual([
      "Source",
      selected === "ready"
        ? "Ready"
        : selected === "warn"
          ? "Warn"
          : "Fallback",
    ]);
  },
);

it("starts independent roots together and waits before their successor", async () => {
  const selection = {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  };
  let record: FlowRecord = {
    id: "flow",
    projectId: "project",
    parentSessionId: "parent",
    graph,
    selection,
    contextMode: "handoff",
    status: "draft",
    nodes: Object.fromEntries(
      graph.nodes.map((node) => [node.id, { status: "pending" }]),
    ),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const started: string[] = [];
  const prompts = new Map<string, string>();
  let releaseRoots: (() => void) | undefined;
  const rootsReady = new Promise<void>((resolve) => {
    releaseRoots = resolve;
  });
  let sequence = 0;
  const labels = new Map<string, string>();
  const runs: PluginSchedulingApi = {
    options: workflowOptions,
    async prepare(
      target: ScheduledRunTarget,
      title: string,
    ): Promise<ScheduledRunTarget> {
      const sessionId = `session-${++sequence}`;
      labels.set(sessionId, title);
      return { ...target, sessionId };
    },
    async start(target: ScheduledRunTarget, prompt: string) {
      const nodeId = target.sessionId.replace("session-", "");
      const id = graph.nodes[Number(nodeId) - 1]?.id ?? "";
      started.push(id);
      prompts.set(id, prompt);
      if (id === "a" || id === "b") {
        if (started.includes("a") && started.includes("b")) releaseRoots?.();
        await rootsReady;
      }
      return { runId: id };
    },
    async startRole() {
      throw new Error("Workflow nodes must use ordinary conversation runs");
    },
    async snapshot(_target: ScheduledRunTarget, runId: string) {
      return {
        outcome: "completed",
        text: `<handoff>${runId} result</handoff>`,
        tools: [],
        metrics: {
          usage: { inputTokens: 120, outputTokens: 30 },
          usageSource: "provider",
          durationMs: 2400,
        },
      };
    },
  } as unknown as PluginSchedulingApi;
  const host = {
    signal: new AbortController().signal,
    scheduling: runs,
    invalidateUi() {},
  } as unknown as PluginContext;
  const store = {
    flow: () => structuredClone(record),
    async saveFlow(value: FlowRecord) {
      record = structuredClone(value);
    },
  } as unknown as WorkflowStore;
  const outcome = await new WorkflowRunner(host, store).run(
    "flow",
    host.signal,
  );
  expect(outcome.success).toBe(true);
  expect(new Set(started.slice(0, 2))).toEqual(new Set(["a", "b"]));
  expect(started[2]).toBe("c");
  expect([...labels.values()]).toEqual(expect.arrayContaining(["A", "B", "C"]));
  expect(prompts.get("c")).toContain("a result");
  expect(prompts.get("c")).toContain("b result");
  expect(record.nodes.c?.usage).toEqual({
    inputTokens: 120,
    outputTokens: 30,
    source: "provider",
  });
});

it.each([
  { unavailable: false, contextMode: "handoff" as const },
  { unavailable: true, contextMode: "handoff" as const },
  { unavailable: false, contextMode: "shared" as const },
  { unavailable: true, contextMode: "shared" as const },
])(
  "uses native task chat and the selected agent without fallback ($contextMode, unavailable $unavailable)",
  async ({ unavailable, contextMode }) => {
    const executor = { source: "example.agents", id: "reviewer" };
    const selected = normalizeGraph({
      nodes: [
        { id: "a", label: "Review", prompt: "Review the changes", executor },
      ],
    });
    const selection = {
      profileId: "profile",
      model: "model",
      reasoningEffort: "medium" as const,
    };
    let record: FlowRecord = {
      id: "flow",
      projectId: "project",
      parentSessionId: "",
      taskId: "workflow",
      graph: selected,
      selection,
      contextMode,
      status: "draft",
      nodes: Object.fromEntries(
        selected.nodes.map((node) => [node.id, { status: "pending" }]),
      ),
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    let preparations = 0;
    const sources: (ScheduledTaskSource | undefined)[] = [];
    const attempts: unknown[] = [];
    const host = {
      signal: new AbortController().signal,
      scheduling: {
        options: workflowOptions,
        prepare: async (
          target: ScheduledRunTarget,
          _title: string,
          fresh: boolean,
          source?: ScheduledTaskSource,
        ) => {
          preparations++;
          expect(fresh).toBe(true);
          sources.push(source);
          return { ...target, sessionId: "review" };
        },
        start: async (
          _target: ScheduledRunTarget,
          _prompt: string,
          _signal: AbortSignal,
          options?: unknown,
        ) => {
          attempts.push(options);
          if (unavailable) throw new Error("The selected agent is unavailable");
          return { runId: "run" };
        },
        snapshot: async () => ({
          outcome: "completed",
          text: "<handoff>Reviewed</handoff>",
          tools: [],
        }),
      },
      invalidateUi() {},
    } as unknown as PluginContext;
    const store = {
      flow: () => structuredClone(record),
      async saveFlow(value: FlowRecord) {
        record = structuredClone(value);
      },
    } as unknown as WorkflowStore;
    const outcome = await new WorkflowRunner(host, store).run(
      "flow",
      host.signal,
    );
    expect(outcome.success).toBe(!unavailable);
    expect(preparations).toBe(1);
    expect(sources).toEqual([
      {
        taskId: "workflow",
        workbenchId: "pal.workflow.workbench",
        conversationMode: "native",
        presentation: {
          label: "Workflow node",
          locales: { "zh-CN": { title: "工作流节点" } },
          icon: "workflow",
          panel: { id: "pal.workflow.canvas", resource: "flow" },
        },
      },
    ]);
    expect(attempts).toEqual([{ executor }]);
    expect(record.nodes.manual).toMatchObject({ status: "completed" });
    expect(record.nodes.manual?.sessionId).toBeUndefined();
  },
);

it("continues a failed node in its existing bound task conversation", async () => {
  const one = normalizeGraph({
    nodes: [{ id: "a", label: "A", prompt: "Complete A" }],
    edges: [],
  });
  const selection = {
    profileId: "profile",
    model: "model",
    reasoningEffort: "medium" as const,
  };
  const oldTarget = { projectId: "project", sessionId: "old", selection };
  let record: FlowRecord = {
    id: "flow",
    projectId: "project",
    parentSessionId: "parent",
    graph: one,
    selection,
    contextMode: "handoff",
    status: "failed",
    nodes: { a: { status: "failed", target: oldTarget, runId: "old-run" } },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  let freshStarts = 0;
  let preparedConversations = 0;
  const runs = {
    options: workflowOptions,
    prepare: async (target: ScheduledRunTarget) => {
      preparedConversations++;
      return { ...target, sessionId: "new" };
    },
    start: async () => {
      freshStarts++;
      return { runId: "new-run" };
    },
    snapshot: async (_target: ScheduledRunTarget, runId: string) =>
      runId === "old-run"
        ? { outcome: "interrupted", text: "", tools: [] }
        : { outcome: "completed", text: "<handoff>done</handoff>", tools: [] },
  } as unknown as PluginSchedulingApi;
  const host = {
    signal: new AbortController().signal,
    scheduling: runs,
    invalidateUi() {},
  } as unknown as PluginContext;
  const store = {
    flow: () => structuredClone(record),
    async saveFlow(value: FlowRecord) {
      record = structuredClone(value);
    },
  } as unknown as WorkflowStore;
  const outcome = await new WorkflowRunner(host, store).run(
    "flow",
    host.signal,
    "a",
  );
  expect(outcome.success).toBe(true);
  expect(freshStarts).toBe(1);
  expect(preparedConversations).toBe(0);
  expect(record.nodes.a?.sessionId).toBe("old");
});
