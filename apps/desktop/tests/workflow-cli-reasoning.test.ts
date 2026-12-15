import { namedUiOwner } from "./fixtures/named-ui-owner";
import { readFileSync } from "node:fs";
import { modelOwnerFixture } from "./fixtures/model-owner";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile, copyFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { startConversationRuntime } from "../../../tools/test-fixtures/conversation-runtime";
import { runSchedulingProtocol } from "../../../tools/test-fixtures/run-scheduling";
import type { RunSchedulingOperations } from "@yomni/contracts/run-execution";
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
} from "@yomni/contracts";
import { publicModelOption } from "../../../tools/test-fixtures/public-model-option";
import { reasoningOptionProfile } from "../../../tools/test-fixtures/reasoning-option-profile";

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

interface CompletedCodexRpc {
  calls: { method: string; params: Record<string, unknown> }[];
  closed: boolean;
}
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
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

async function fixture(profile: ModelProfile = cliProfile) {
  const directory = await mkdtemp(join(tmpdir(), "yomni-workflow-cli-runtime-"));
  const controller = new AbortController();
  cleanups.push(async () => {
    controller.abort();
    await rm(directory, { recursive: true, force: true });
  });
  const rpcConnections: CompletedCodexRpc[] = [];
  const modelOwner = await modelOwnerFixture(join(directory, "models"));
  cleanups.push(() => modelOwner.close());
  const cliClient = await modelOwner.enableCli();
  const wireLog = join(directory, "wire.jsonl"),
    entry = join(directory, "native.cjs"),
    shim = join(directory, "native.cmd");
  await copyFile(
    fileURLToPath(new URL("./fixtures/workflow-codex.cjs", import.meta.url)),
    entry,
  );
  await writeFile(shim, '@"node" "%dp0%\\native.cjs" %*');
  const actualConnection = await cliClient.save({
    name: "Native fixture",
    adapterId: "codex",
    authentication: "cli",
    enabled: true,
    executable: shim,
    models: cliProfile.models,
  });
  await cliClient.inspect(actualConnection.id);
  await writeFile(wireLog, "");
  const apiDispatches: ModelSelection[] = [];

  const transcripts = new Map<string, ChatMessage[]>();
  const results = new Map<string, ScheduledRunSnapshot>();
  // This is the actual host producer, not a plugin-specific reimplementation of model metadata.
  const models = [
    publicModelOption(profile, profile.models),
    publicModelOption(reasoningOptionProfile, reasoningOptionProfile.models),
  ];
  const scheduling: Partial<RunSchedulingOperations> = {
    options: async () => ({
      conversations: [],
      models,
      isolatedWorkspaces: false,
    }),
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
      const history = transcripts.get(target.sessionId) ?? [];
      history.push({
        id: randomUUID(),
        role: "user",
        content: prompt,
        createdAt: new Date().toISOString(),
      });
      transcripts.set(target.sessionId, history);
      const runtime = await modelOwner.nativeRuntime(
        { ...target.selection, profileId: actualConnection.id },
        { signal },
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
      const all = readFileSync(wireLog, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const latest = all.slice(
        all.map((row: { kind?: string }) => row.kind).lastIndexOf("spawn"),
      );
      const pid = latest[0]!.pid as number;
      await expect
        .poll(() => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      rpcConnections.push({
        closed: true,
        calls: latest.filter(
          (row: { method?: string }) =>
            row.method &&
            ["thread/start", "thread/resume", "turn/start"].includes(
              row.method,
            ),
        ),
      });
      results.set(runId, { outcome: "completed", text, tools: [] });
      return { runId };
    },
    snapshot: async (_target, runId) =>
      results.get(runId) ?? { outcome: "unknown", text: "", tools: [] },
  };
  const schedulingSource = runSchedulingProtocol(scheduling, (_method, call) =>
    expect(call.caller).toBe("yomni.workflow"),
  );
  const workflowSource = await builtSource("workflow");
  const h = await startConversationRuntime({
    root: join(directory, "runtime"),
    sources: [
      schedulingSource,
      workflowSource,
      namedUiOwner("conversation-views"),
      namedUiOwner("composer"),
    ],
  });
  cleanups.push(() => h.close());
  const storage = join(h.root, "yomni.workflow", "workflow-workbench.json");
  const snapshot = async () =>
    JSON.parse(await readFile(storage, "utf8")) as {
      workflows: WorkflowDefinitionFixture[];
      flows: (WorkflowRunFixture & { id: string; taskId?: string })[];
    };
  const context = {
    projectId: "fixture-project",
    sessionId: "",
    runId: "",
    workspacePath: directory,
    signal: controller.signal,
  };
  const request = { id: "yomni.workflow.workbench", sessionId: "", locale: "en" };
  const act = (action: string, value: Record<string, unknown>) =>
    h.runtime.ui.request(
      { ...request, action: { id: action, value: JSON.stringify(value) } },
      context,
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
    create: async (
      selection: ModelSelection,
      nodes: WorkflowPayloadNode[] = [task()],
    ) => {
      const before = new Set(
        (await snapshot().catch(() => ({ workflows: [] }))).workflows.map(
          (row) => row.id,
        ),
      );
      await act("createWorkflow", {
        title: "CLI reasoning regression",
        graph: graph(nodes),
        selection,
      });
      const id = (await snapshot()).workflows.find(
        (row) => !before.has(row.id),
      )!.id;
      return id;
    },
    update: (
      workflowId: string,
      selection: ModelSelection,
      nodes: WorkflowPayloadNode[] = [task()],
    ) =>
      act("updateWorkflow", {
        workflowId,
        title: "CLI reasoning regression",
        graph: graph(nodes),
        selection,
      }),
    reopen: async (id: string) => {
      const stored = (await snapshot()).workflows.find((row) => row.id === id);
      expect(stored).toBeDefined();
      const selected = new Set(
        h.runtime
          .list()
          .filter((row) => row.state === "active")
          .map((row) => row.manifest.id),
      );
      selected.delete("yomni.workflow");
      await h.runtime.reconcile(selected);
      selected.add("yomni.workflow");
      await h.runtime.reconcile(selected);
      const view = await h.runtime.ui.request(request, context);
      expect(
        (
          view.data as { workflows: WorkflowDefinitionFixture[] }
        ).workflows.find((row) => row.id === id),
      ).toEqual(stored);
      return stored!;
    },
    run: async (workflowId: string) => {
      const before = new Set((await snapshot()).flows.map((row) => row.id));
      const tasksBefore = new Set(h.runtime.tasks.list().map((row) => row.id));
      await act("runWorkflow", { workflowId });
      const task = h.runtime.tasks
        .list()
        .find(
          (row) => row.owner === "yomni.workflow" && !tasksBefore.has(row.id),
        );
      expect(task).toBeDefined();
      await h.runtime.tasks.result(task!.id);
      const flow = (await snapshot()).flows.find((row) => !before.has(row.id))!;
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

      const unconfigured: ModelSelection = {
        profileId: cliProfile.id,
        model: cliModel,
        reasoningEffort: apiEffort,
      };
      await f.update(id, unconfigured, nodes);
      const initialDefinition = await f.reopen(id);
      await f.run(id);
      expect(f.turns()[0]).toMatchObject({ model: cliModel });
      expect(f.turns()[0]).not.toHaveProperty("effort");
      const inherited = initialDefinition.graph.nodes.find(
        (node) => node.id === "api-grade",
      );
      expect(inherited).not.toHaveProperty("reasoningEffort");
      expect(inherited).not.toHaveProperty("cliReasoning");

      // Reopening must preserve inheritance for subsequent changes.
      const reopenedNodes = initialDefinition.graph.nodes
        .filter((node) => node.kind === "agent")
        .map((node) => ({ ...task(node.id), ...node, kind: "agent" as const }));
      await f.update(
        id,
        {
          ...unconfigured,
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

  it("saves the advertised native default and sends it on the first turn after reopening", async () => {
    const f = await fixture({
      ...cliProfile,
      modelConfigurations: {
        ...cliProfile.modelConfigurations,
        "high-model": {
          ...cliProfile.modelConfigurations!["high-model"],
          cliReasoningOptions: [
            { id: "high", label: "High" },
            { id: "xhigh", label: "Extra high", isDefault: true },
          ],
        },
      },
    });
    const id = await f.create({
      profileId: cliProfile.id,
      model: "high-model",
      reasoningEffort: "high",
    });
    expect((await f.reopen(id)).selection.cliReasoning).toBe("xhigh");
    await f.run(id);
    expect(f.turns()[0]).toMatchObject({ model: "high-model", effort: "xhigh" });
  });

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
    "keeps an explicit native %s distinct from an omitted value after save and reopen",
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

  it("omits unknown effort and resolves a legacy empty override to the only available level", async () => {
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
      task("legacy-empty", { cliReasoning: "" }),
    ]);
    expect(
      (await f.reopen(resetId)).graph.nodes.find(
        (node) => node.id === "legacy-empty",
      ),
    ).toHaveProperty("cliReasoning", "low");
    await f.run(resetId);
    expect(f.turns()[1]).toHaveProperty("effort", "low");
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

  it("hands results along edges while keeping each node's session and native reasoning independent after reopening", async () => {
    const f = await fixture();
    const id = await f.create(lowSelection, [
      task("first", {
        prompt: "Unique first task objective.",
        model: "high-model",
        cliReasoning: "xhigh",
      }),
      task("second", { model: "native-model", cliReasoning: "max" }),
    ]);
    await f.reopen(id);
    const flow = await f.run(id);
    expect(f.turns().map((turn) => [turn.model, turn.effort])).toEqual([
      ["high-model", "xhigh"],
      ["native-model", "max"],
    ]);
    expect(flow.nodes.first?.sessionId).toBeTruthy();
    expect(flow.nodes.second?.sessionId).not.toBe(flow.nodes.first?.sessionId);
    expect(f.rpcConnections[1]!.calls[0]!.method).toBe("thread/start");
    const successorInput = JSON.stringify(f.turns()[1]!.input);
    expect(successorInput).toContain("Fixture completed.");
    expect(successorInput).not.toContain("Unique first task objective.");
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
