import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ChatMessage,
  ModelProfile,
  ModelRequest,
  ModelSelection,
  PluginContext,
  PluginSchedulingApi,
  ScheduledRunSnapshot,
  RunId,
  ToolContext,
} from "@anypal/contracts";
import {
  CodexRuntime,
  type ThreadBinding,
} from "../src/main/connections/protocols/codex-runtime";
import type {
  AgentRpc,
  RpcMessage,
} from "../src/main/connections/transport/stdio-rpc";
import { publicModelOption } from "../src/main/services/public-model-option";
import { reasoningOptionProfile } from "./fixtures/reasoning-option-profile";

type WorkflowContextMode = "handoff" | "none" | "shared";
interface WorkflowPayloadNode {
  id: string;
  kind?: "agent";
  label: string;
  prompt: string;
  description: string;
  position: { x: number; y: number };
  profileId?: string;
  model?: string;
  reasoningEffort?: ModelSelection["reasoningEffort"];
  cliReasoning?: string;
}
interface WorkflowDefinitionFixture {
  id: string;
  selection: ModelSelection;
  graph: { nodes: { id: string; kind?: string; cliReasoning?: string }[] };
}
interface WorkflowRunFixture {
  status: string;
  error?: string;
  nodes: Record<string, { sessionId?: string }>;
}

interface WorkflowServiceFixture {
  initialize(): Promise<void>;
  dispose(): void;
  snapshot(
    context: ToolContext,
    toolCallId?: string,
    projectWide?: boolean,
  ): { workflows: WorkflowDefinitionFixture[] };
  act(
    input: { action: string; value?: string },
    context: ToolContext,
    toolCallId?: string,
    projectWide?: boolean,
  ): Promise<unknown>;
  store: { flow(id: string): WorkflowRunFixture | undefined };
}

// Keep the plugin's compilation boundary: the host enables stricter optional
// property checks than this independently built plugin. Bundle its real source
// in memory rather than making host tsc re-typecheck unrelated plugin methods.
const bundledWorkflow = await build({
  stdin: {
    contents:
      'export { WorkflowService } from "./src/service.ts"; export { WorkflowStore } from "./src/store.ts";',
    resolveDir: fileURLToPath(
      new URL("../../../plugins/workflow/", import.meta.url),
    ),
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const workflowModuleUrl = `data:text/javascript;base64,${Buffer.from(bundledWorkflow.outputFiles[0]!.contents).toString("base64")}`;
const workflowModule = await import(workflowModuleUrl);
const WorkflowService = workflowModule.WorkflowService as new (
  host: PluginContext,
) => WorkflowServiceFixture;
const WorkflowStore = workflowModule.WorkflowStore as new (
  directory: string,
) => {
  load(): Promise<void>;
  workflow(id: string): WorkflowDefinitionFixture | undefined;
};

const cliProfile: ModelProfile = {
  id: "fixture-cli",
  name: "Offline Codex fixture",
  providerId: "fixture.codex",
  connection: {
    kind: "agent",
    adapterId: "codex",
    instanceId: "offline-fixture",
  },
  enabled: true,
  protocol: "openai-chat",
  baseUrl: "",
  defaultModel: "low-model",
  models: ["low-model", "high-model", "native-model"],
  hasApiKey: false,
  updatedAt: "",
  modelConfigurations: {
    "low-model": {
      reasoningEfforts: ["low"],
      defaultReasoningEffort: "low",
      cliReasoningOptions: [{ id: "low", label: "Low" }],
    },
    "high-model": {
      reasoningEfforts: ["high", "xhigh"],
      defaultReasoningEffort: "high",
      cliReasoningOptions: [
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra high" },
      ],
    },
    "native-model": {
      reasoningEfforts: ["default", "max"],
      defaultReasoningEffort: "default",
      cliReasoningOptions: [
        { id: "default", label: "Model default" },
        { id: "max", label: "Maximum" },
        { id: "ultra-native", label: "Native custom" },
      ],
    },
  },
};

/** Only the RPC transport is substituted. CodexRuntime still builds every thread/turn request. */
class CompletedCodexRpc implements AgentRpc {
  readonly listeners = new Set<(message: RpcMessage) => void>();
  readonly calls: { method: string; params: Record<string, unknown> }[] = [];
  closed = false;
  constructor(
    private readonly threadId: string,
    private readonly turnId: string,
  ) {}
  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    this.calls.push({
      method,
      params: structuredClone(params) as Record<string, unknown>,
    });
    if (method === "thread/start" || method === "thread/resume")
      return { thread: { id: this.threadId } } as T;
    if (method === "turn/start") {
      for (const listener of this.listeners) {
        listener({
          method: "item/agentMessage/delta",
          params: {
            threadId: this.threadId,
            delta: "<handoff>Fixture completed.</handoff>",
          },
        });
        listener({
          method: "turn/completed",
          params: {
            threadId: this.threadId,
            turn: { id: this.turnId, status: "completed" },
          },
        });
      }
      return { turn: { id: this.turnId } } as T;
    }
    throw new Error(`Unexpected fixture RPC: ${method}`);
  }
  notify() {}
  reply() {}
  reject() {}
  subscribe(listener: (message: RpcMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close() {
    this.closed = true;
  }
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const lowSelection: ModelSelection = {
  profileId: cliProfile.id,
  model: "low-model",
  reasoningEffort: "low",
  cliReasoning: "low",
};
const task = (
  id = "task",
  overrides: Partial<WorkflowPayloadNode> = {},
): WorkflowPayloadNode => ({
  id,
  kind: "agent",
  label: id,
  prompt: "Inspect the fixture.",
  description: "",
  position: { x: 320, y: 80 },
  ...overrides,
});
const graph = (nodes: WorkflowPayloadNode[] = [task()]) => ({
  title: "CLI reasoning regression",
  nodes: [
    {
      id: "manual",
      kind: "trigger" as const,
      trigger: { type: "manual" as const },
      label: "Manual trigger",
      prompt: "",
      description: "",
      position: { x: 0, y: 80 },
    },
    ...nodes,
  ],
  edges: nodes.map((node, index) => ({
    source: index ? nodes[index - 1]!.id : "manual",
    target: node.id,
    delayMs: 0,
  })),
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "pal-workflow-cli-runtime-"));
  const controller = new AbortController();
  let dispose = () => {};
  cleanups.push(async () => {
    controller.abort();
    dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const rpcConnections: CompletedCodexRpc[] = [];
  const apiDispatches: ModelSelection[] = [];
  const background: ((signal: AbortSignal) => Promise<void>)[] = [];
  const bindings = new Map<string, ThreadBinding>();
  const transcripts = new Map<string, ChatMessage[]>();
  const results = new Map<string, ScheduledRunSnapshot>();
  // This is the actual host producer, not a plugin-specific reimplementation of model metadata.
  const models = [
    publicModelOption(cliProfile, cliProfile.models),
    publicModelOption(reasoningOptionProfile, reasoningOptionProfile.models),
  ];
  const scheduling: PluginSchedulingApi = {
    options: async () => ({ conversations: [], models }),
    target: async (projectId, sessionId, selection) => ({
      projectId,
      sessionId,
      selection: structuredClone(selection),
    }),
    prepare: async (target) => ({
      ...target,
      sessionId: target.sessionId || randomUUID(),
    }),
    capture: async () => ({
      projectId: "fixture-project",
      sessionId: "",
      selection: lowSelection,
    }),
    inspect: async () => ({ busy: false, outcome: "completed" }),
    start: async (target, prompt, signal) => {
      const runId = randomUUID() as RunId;
      if (target.selection.profileId !== cliProfile.id) {
        // API requests do not cross the CLI transport. Observe the prepared request at dispatch.
        apiDispatches.push(structuredClone(target.selection));
        results.set(runId, {
          outcome: "completed",
          text: "API fixture completed.",
          tools: [],
        });
        return { runId };
      }
      const rpc = new CompletedCodexRpc(target.sessionId, runId);
      rpcConnections.push(rpc);
      const history = transcripts.get(target.sessionId) ?? [];
      history.push({
        id: randomUUID(),
        role: "user",
        content: prompt,
        createdAt: new Date().toISOString(),
      });
      transcripts.set(target.sessionId, history);
      const runtime = new CodexRuntime(
        {
          connect: async () => rpc,
          load: async (sessionId) => bindings.get(sessionId),
          save: async (sessionId, binding) => {
            bindings.set(sessionId, binding);
          },
          approve: async () => {
            throw new Error("Offline fixture must not ask for approval");
          },
        },
        target.selection,
      );
      const request = {
        sessionId: target.sessionId,
        runId,
        workspacePath: directory,
        signal,
        tools: [],
        messages: history,
      } as unknown as ModelRequest;
      let text = "";
      let completed = false;
      for await (const event of runtime.run(request)) {
        if (event.type === "text-delta") text += event.text;
        if (event.type === "completed") completed = true;
      }
      expect(completed).toBe(true);
      expect(rpc.closed).toBe(true);
      results.set(runId, { outcome: "completed", text, tools: [] });
      return { runId };
    },
    snapshot: async (_target, runId) =>
      results.get(runId) ?? { outcome: "unknown", text: "", tools: [] },
  };
  const host = {
    storagePath: directory,
    signal: controller.signal,
    scheduling,
    runBackground: (
      _context: unknown,
      operation: (signal: AbortSignal) => Promise<void>,
    ) => {
      background.push(operation);
    },
    invalidateUi() {},
  } as unknown as PluginContext;
  const context = {
    projectId: "fixture-project",
    sessionId: "",
    workspacePath: directory,
    signal: controller.signal,
  } as ToolContext;
  let service = new WorkflowService(host);
  dispose = () => service.dispose();
  await service.initialize();
  const act = (action: string, value: Record<string, unknown>) =>
    service.act(
      { action, value: JSON.stringify(value) },
      context,
      undefined,
      true,
    );
  return {
    models,
    rpcConnections,
    apiDispatches,
    turns: () =>
      rpcConnections.flatMap((rpc) =>
        rpc.calls
          .filter((call) => call.method === "turn/start")
          .map((call) => call.params),
      ),
    service: () => service,
    create: async (
      selection: ModelSelection,
      nodes: WorkflowPayloadNode[] = [task()],
      contextMode: WorkflowContextMode = "handoff",
    ) => {
      const { id } = (await act("createWorkflow", {
        title: "CLI reasoning regression",
        graph: graph(nodes),
        contextMode,
        selection,
      })) as { id: string };
      return id;
    },
    update: (
      workflowId: string,
      selection: ModelSelection,
      nodes: WorkflowPayloadNode[] = [task()],
      contextMode: WorkflowContextMode = "handoff",
    ) =>
      act("updateWorkflow", {
        workflowId,
        title: "CLI reasoning regression",
        graph: graph(nodes),
        contextMode,
        selection,
      }),
    reopen: async (id: string) => {
      // Read independently from disk before reopening the service used to execute it.
      const store = new WorkflowStore(directory);
      await store.load();
      const stored = store.workflow(id);
      expect(stored).toBeDefined();
      service.dispose();
      service = new WorkflowService(host);
      await service.initialize();
      expect(
        service
          .snapshot(context, undefined, true)
          .workflows.find((row) => row.id === id),
      ).toEqual(stored);
      return stored!;
    },
    run: async (workflowId: string) => {
      const { flowId } = (await act("runWorkflow", { workflowId })) as {
        flowId: string;
      };
      const operation = background.shift();
      expect(operation).toBeDefined();
      await operation!(controller.signal);
      const flow = service.store.flow(flowId)!;
      expect(
        flow.status,
        JSON.stringify({ error: flow.error, nodes: flow.nodes }),
      ).toBe("completed");
      return flow;
    },
  };
}

describe("workflow CLI selections reach native Codex turn requests", () => {
  it.each([
    {
      apiModel: "automatic",
      apiEffort: "default",
      cliModel: "native-model",
      nativeChoice: "max",
    },
    {
      apiModel: "power",
      apiEffort: "high",
      cliModel: "high-model",
      nativeChoice: "xhigh",
    },
  ] as const)(
    "does not turn a saved API $apiEffort node grade into native reasoning when the workflow switches to CLI",
    async ({ apiModel, apiEffort, cliModel, nativeChoice }) => {
      const f = await fixture();
      const nodes = [task("api-grade", { reasoningEffort: apiEffort })];
      const id = await f.create(
        {
          profileId: reasoningOptionProfile.id,
          model: apiModel,
          reasoningEffort: apiEffort,
        },
        nodes,
      );
      const apiDefinition = await f.reopen(id);
      expect(
        apiDefinition.graph.nodes.find((node) => node.id === "api-grade"),
      ).toHaveProperty("reasoningEffort", apiEffort);

      const followCli: ModelSelection = {
        profileId: cliProfile.id,
        model: cliModel,
        reasoningEffort: apiEffort,
      };
      await f.update(id, followCli, nodes);
      const followDefinition = await f.reopen(id);
      await f.run(id);
      expect(f.turns()[0]).toMatchObject({ model: cliModel });
      expect(f.turns()[0]).not.toHaveProperty("effort");
      const inherited = followDefinition.graph.nodes.find(
        (node) => node.id === "api-grade",
      );
      expect(inherited).not.toHaveProperty("reasoningEffort");
      expect(inherited).not.toHaveProperty("cliReasoning");

      // Forward the actual reopened payload. Missing native selection must stay
      // inherited, rather than becoming an explicit empty-string Follow choice.
      const reopenedNodes = followDefinition.graph.nodes
        .filter((node) => node.kind === "agent")
        .map((node) => ({ ...task(node.id), ...node, kind: "agent" as const }));
      await f.update(
        id,
        {
          ...followCli,
          reasoningEffort: nativeChoice,
          cliReasoning: nativeChoice,
        },
        reopenedNodes,
      );
      const chosenDefinition = await f.reopen(id);
      const chosenNode = chosenDefinition.graph.nodes.find(
        (node) => node.id === "api-grade",
      );
      expect(chosenNode).not.toHaveProperty("reasoningEffort");
      expect(chosenNode).not.toHaveProperty("cliReasoning");
      await f.run(id);
      expect(f.turns()[1]).toMatchObject({
        model: cliModel,
        effort: nativeChoice,
      });
    },
  );

  it("clears an unsupported global low choice on model change, then executes a newly saved xhigh choice", async () => {
    const f = await fixture();
    const id = await f.create(lowSelection);
    await f.update(id, { ...lowSelection, model: "high-model" });
    const changed = await f.reopen(id);
    expect(changed.selection.model).toBe("high-model");
    expect(changed.selection).not.toHaveProperty("cliReasoning");
    await f.run(id);
    expect(f.turns()[0]).toMatchObject({ model: "high-model" });
    expect(f.turns()[0]).not.toHaveProperty("effort");
    await f.update(id, {
      profileId: cliProfile.id,
      model: "high-model",
      reasoningEffort: "xhigh",
      cliReasoning: "xhigh",
    });
    expect((await f.reopen(id)).selection.cliReasoning).toBe("xhigh");
    await f.run(id);
    expect(f.turns()[1]).toMatchObject({
      model: "high-model",
      effort: "xhigh",
    });
  });

  it("does not leak inherited low into a node's different CLI model", async () => {
    const f = await fixture();
    const id = await f.create(lowSelection, [
      task("different-model", { model: "high-model" }),
    ]);
    await f.reopen(id);
    await f.run(id);
    expect(f.turns()).toHaveLength(1);
    expect(f.turns()[0]).toMatchObject({ model: "high-model" });
    expect(f.turns()[0]).not.toHaveProperty("effort");
  });

  it("persists explicit native high and xhigh node overrides through graph normalization and restart", async () => {
    const f = await fixture();
    const nodes = [
      task("high-task", {
        model: "high-model",
        reasoningEffort: "high",
        cliReasoning: "high",
      }),
      task("xhigh-task", {
        model: "high-model",
        reasoningEffort: "xhigh",
        cliReasoning: "xhigh",
      }),
    ];
    const id = await f.create(lowSelection, nodes);
    const stored = await f.reopen(id);
    expect(
      stored.graph.nodes
        .filter((node) => node.kind === "agent")
        .map((node) => node.cliReasoning),
    ).toEqual(["high", "xhigh"]);
    await f.run(id);
    expect(f.turns().map((turn) => turn.effort)).toEqual(["high", "xhigh"]);
  });

  it.each(["default", "max"] as const)(
    "preserves an explicitly selected native %s node override when API-grade inference is disabled",
    async (native) => {
      const f = await fixture();
      const id = await f.create(lowSelection, [
        task("native-override", {
          model: "native-model",
          cliReasoning: native,
        }),
      ]);
      const stored = await f.reopen(id);
      expect(
        stored.graph.nodes.find((node) => node.id === "native-override"),
      ).toHaveProperty("cliReasoning", native);
      await f.run(id);
      expect(f.turns()[0]).toMatchObject({
        model: "native-model",
        effort: native,
      });
    },
  );

  it.each(["default", "max"] as const)(
    "keeps an explicit native %s distinct from following CLI defaults after save and reopen",
    async (native) => {
      const f = await fixture();
      const selection: ModelSelection = {
        profileId: cliProfile.id,
        model: "native-model",
        reasoningEffort: native,
        cliReasoning: native,
      };
      const id = await f.create(selection);
      const stored = await f.reopen(id);
      expect(stored.selection).toEqual(selection);
      await f.run(id);
      expect(f.turns()).toHaveLength(1);
      expect(f.turns()[0]).toHaveProperty("effort", native);
    },
  );

  it("omits turn effort for follow-CLI selections, including an explicit node reset of inherited low", async () => {
    const f = await fixture();
    const id = await f.create({
      profileId: cliProfile.id,
      model: "native-model",
      reasoningEffort: "max",
    });
    expect((await f.reopen(id)).selection).not.toHaveProperty("cliReasoning");
    await f.run(id);
    expect(f.turns()[0]).not.toHaveProperty("effort");
    const resetId = await f.create(lowSelection, [
      task("follow-cli", { cliReasoning: "" }),
    ]);
    expect(
      (await f.reopen(resetId)).graph.nodes.find(
        (node) => node.id === "follow-cli",
      ),
    ).toHaveProperty("cliReasoning", "");
    await f.run(resetId);
    expect(f.turns()[1]).not.toHaveProperty("effort");
  });

  it("removes stale native choices when global or node model selection changes from CLI to API", async () => {
    const f = await fixture();
    const id = await f.create(lowSelection);
    await f.update(id, {
      profileId: reasoningOptionProfile.id,
      model: "plain",
      reasoningEffort: "none",
      cliReasoning: "low",
    });
    expect((await f.reopen(id)).selection).not.toHaveProperty("cliReasoning");
    await f.run(id);
    const nodeId = await f.create(lowSelection, [
      task("api-task", {
        profileId: reasoningOptionProfile.id,
        model: "power",
        reasoningEffort: "high",
        cliReasoning: "low",
      }),
    ]);
    const node = (await f.reopen(nodeId)).graph.nodes.find(
      (row) => row.id === "api-task",
    );
    expect(node).not.toHaveProperty("cliReasoning");
    expect(node).toMatchObject({
      profileId: reasoningOptionProfile.id,
      model: "power",
      reasoningEffort: "high",
    });
    await f.run(nodeId);
    expect(f.apiDispatches).toHaveLength(2);
    expect(f.apiDispatches[1]).toMatchObject({
      profileId: reasoningOptionProfile.id,
      model: "power",
      reasoningEffort: "high",
    });
    expect(
      f.apiDispatches.every(
        (selection) => !Object.hasOwn(selection, "cliReasoning"),
      ),
    ).toBe(true);
    expect(f.turns()).toHaveLength(0);
    expect(
      f.models.find((model) => model.profileId === reasoningOptionProfile.id),
    ).not.toHaveProperty("cliReasoningOptions");
  });

  it("uses the shared conversation's native choice and ignores all node model/native overrides", async () => {
    const f = await fixture();
    const id = await f.create(
      lowSelection,
      [
        task("first", {
          model: "high-model",
          reasoningEffort: "xhigh",
          cliReasoning: "xhigh",
        }),
        task("second", {
          model: "native-model",
          reasoningEffort: "max",
          cliReasoning: "max",
        }),
      ],
      "shared",
    );
    await f.reopen(id);
    const flow = await f.run(id);
    expect(f.turns().map((turn) => [turn.model, turn.effort])).toEqual([
      ["low-model", "low"],
      ["low-model", "low"],
    ]);
    expect(
      new Set(
        Object.values(flow.nodes).flatMap((node) =>
          node.sessionId ? [node.sessionId] : [],
        ),
      ).size,
    ).toBe(1);
    expect(f.rpcConnections[1]!.calls[0]!.method).toBe("thread/resume");
  });

  it("transports catalogued native identifiers independently of the generic reasoning enum", async () => {
    const f = await fixture();
    const id = await f.create({
      profileId: cliProfile.id,
      model: "native-model",
      reasoningEffort: "default",
      cliReasoning: "ultra-native",
    });
    expect((await f.reopen(id)).selection.cliReasoning).toBe("ultra-native");
    await f.run(id);
    expect(f.turns()[0]).toHaveProperty("effort", "ultra-native");
  });
});
