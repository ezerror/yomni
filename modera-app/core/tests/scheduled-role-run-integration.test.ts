import { expect, test, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DelegateDefinition, ModelAdapter, ModelRequest, RunEvent, SessionEvent, SessionId, StartRunInput } from "@modera/contracts";
import { SessionEventJournal, ToolExecutor, ToolRegistry } from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { ScheduledWorkspaceService } from "../apps/desktop/src/main/services/scheduled-workspace-service";
import { schedulingExtension, type PluginSchedulingHostApi } from "../apps/desktop/src/main/plugins/scheduling-extension";
import { RunService } from "./fixtures/default-agent";
import { builtPlugin } from "./built-plugin";

const owner = "modera.kanban";
const selection = { profileId: "profile", model: "test", reasoningEffort: "medium" as const };
const role: DelegateDefinition = { id: "worker", name: "Worker", prompt: "ROLE_POLICY_MARKER", tools: ["read_fixture"] };

async function harness(mode: "success" | "stall" | "denied" | "tokens" = "success", isolated = false) {
  await builtPlugin("default-agent");
  const directory = await mkdtemp(join(tmpdir(), "modera-role-run-"));
  const repository = new JsonConversationRepository(directory);
  const conversations = new ConversationService(repository);
  const workspaces = new ScheduledWorkspaceService(conversations, () => ({
    available: () => true,
    allocate: async request => {
      const path = join(directory, `workspace-${request.taskId}`);
      await mkdir(path);
      return { kind: "git-worktree", path };
    },
  }));
  const events: RunEvent[] = [];
  const journal: SessionEvent[] = [];
  const requests: ModelRequest[] = [];
  const lifetime = new AbortController();
  const registry = new ToolRegistry();
  const read = vi.fn(async () => "exact tool evidence");
  const write = vi.fn(async () => "changed");
  for (const [id, permissions, execute] of [
    ["read_fixture", ["workspace.read"], read],
    ["write_fixture", ["workspace.write"], write],
    ["spawn_fixture", ["runs.delegate"], write],
    ["schedule_fixture", ["runs.schedule"], write],
  ] as const) registry.register("workspace", {
    definition: { id, title: id, description: id, inputSchema: { type: "object" }, requiredPermissions: permissions },
    isAvailable: context => !!context.workspacePath,
    execute,
  });
  registry.register("workspace", {
    definition: { id: "ask_fixture", title: "Ask", description: "Ask", inputSchema: { type: "object" }, requiredPermissions: [], executionKind: "interaction" },
    execute: write,
  });
  const approvals = vi.fn(async () => true);
  const executor = new ToolExecutor(registry, approvals, new Set(["workspace.read", "workspace.write", "runs.delegate", "runs.schedule"]));
  const adapter: ModelAdapter = {
    async *stream(request) {
      requests.push(request);
      if (mode === "stall") {
        await new Promise<void>(resolve => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        request.signal.throwIfAborted();
      }
      if (!request.messages.some(message => message.role === "tool"))
        yield { type: "tool-call", id: "fixture-call", name: mode === "denied" ? "write_fixture" : "read_fixture", input: {} };
      else yield { type: "text-delta", text: "Exact final role report." };
      yield { type: "completed", ...(mode === "tokens" ? { usage: { inputTokens: 100, outputTokens: 20 } } : {}) };
    },
  };
  let enabled = true;
  const available = (plugin: string, scope?: string) => enabled && plugin === owner && scope === "project";
  const models = { resolve: vi.fn(async (id: string) => ({
    id, enabled: true, name: "Fixture", protocol: "openai-chat", baseUrl: "https://example.invalid",
    defaultModel: "test", models: ["test", "role-model"], hasApiKey: true, updatedAt: "",
    ...(id === "external" ? { connection: { kind: "agent" } } : {}),
  })) };
  const createAdapter = vi.fn((_profile: unknown, _input: StartRunInput) => adapter);
  const service = new RunService(conversations, models as never,
    new SessionEventJournal({ list: async id => journal.filter(event => event.sessionId === id), append: async event => { journal.push(event); } }),
    event => { events.push(event); }, createAdapter, executor,
    async (projectId, sessionId) => (await conversations.scheduledWorkspace(sessionId, projectId))?.path ?? join(directory, await conversations.workspaceSession(sessionId, projectId)),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, available, available);
  const backend: PluginSchedulingHostApi = {
    target: async (projectId, sessionId, chosen, authorizationProjectId) => ({ projectId, sessionId, selection: chosen, ...(authorizationProjectId ? { authorizationProjectId } : {}) }),
    prepare: async (target, title, _fresh, source) => {
      const conversation = await conversations.create(target.projectId);
      await conversations.update(conversation.id, { title });
      const workspace = source?.workspace ? await workspaces.resolve(target.projectId, source) : undefined;
      if (source?.owner) await conversations.setScheduledSource(conversation.id, { taskId: source.taskId, workbenchId: source.workbenchId, owner: source.owner, projectId: target.authorizationProjectId ?? target.projectId, ...(workspace ? { workspace } : {}) });
      return { ...target, sessionId: conversation.id };
    },
    capture: async context => service.captureScheduledTarget(context),
    start: target => service.start({ ...target, sessionId: target.sessionId as SessionId, content: "ordinary" }),
    inspect: (target, runId, plugin) => service.inspectScheduledTarget(target, runId, plugin),
    startRole: (...args) => service.startScheduledRole(...args),
    stop: (...args) => service.stopScheduledRun(...args),
    result: (...args) => service.scheduledRunResult(...args),
  };
  const api = schedulingExtension(available, () => backend).context!({ source: { manifest: { id: owner, permissions: ["runs.schedule", "runs.delegate"] } }, controller: lifetime } as never).scheduling!;
  if (!api.startRole || !api.stop || !api.result) throw new Error("Role execution capability missing");
  const roleApi = { ...api, startRole: api.startRole, stop: api.stop, result: api.result };
  const target = await api.prepare!({ projectId: isolated ? "project" : "independent", sessionId: "", selection, ...(!isolated ? { authorizationProjectId: "project" } : {}) }, "Task title", true,
    { taskId: "task", workbenchId: "modera.kanban.workbench", owner: "forged", ...(isolated ? { workspace: "git-worktree" } : {}) });
  return { directory, repository, conversations, service, api: roleApi, target, requests, events, models, createAdapter, read, write, approvals, lifetime,
    disable: () => { enabled = false; service.delegation.stopUnavailable(); },
    async settle(runId: string) {
      await vi.waitFor(async () => expect((await service.inspectScheduledTarget(target, runId, owner)).busy).toBe(false));
      return api.result!(target, runId);
    },
    async dispose() {
      service.cancelAll();
      lifetime.abort();
      await vi.waitFor(async () => expect((await service.list()).every(run => ["completed", "cancelled", "failed", "interrupted"].includes(run.status))).toBe(true));
      await service.closeObservationReplay();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("parentless role launches enforce a persisted model/prompt/tools snapshot and retrieve only its terminal text after restart", async () => {
  const h = await harness();
  try {
    const chosen = { ...role, selection: { ...selection, model: "role-model" }, limits: { maxSteps: 3, maxTokens: 10000, maxDurationMs: 30000 } };
    const starting = h.api.startRole(h.target, chosen, "Task input", h.lifetime.signal);
    chosen.prompt = "MUTATED_POLICY";
    chosen.selection.model = "test";
    chosen.tools = ["write_fixture"];
    chosen.limits.maxSteps = 1;
    const started = await starting;
    expect(await h.settle(started.runId)).toEqual({ outcome: "completed", text: "Exact final role report." });
    const conversation = (await h.conversations.get(h.target.sessionId as SessionId))!;
    expect(conversation.title).toBe("Task title");
    expect(conversation.delegationSource).toBeUndefined();
    expect(conversation.scheduledSource?.owner).toBe(owner);
    expect(conversation.delegateExecution).toEqual({ prompt: "ROLE_POLICY_MARKER", selection: { ...selection, model: "role-model" }, toolIds: ["read_fixture"], limits: { maxSteps: 3, maxTokens: 10000, maxDurationMs: 30000 } });
    expect(h.createAdapter.mock.calls[0]?.[1]?.selection.model).toBe("role-model");
    expect(h.requests[0]?.workspacePath).toBe(join(h.directory, h.target.sessionId));
    expect(JSON.stringify(h.requests[0]?.messages)).toContain("ROLE_POLICY_MARKER");
    expect(JSON.stringify(h.requests)).not.toContain("MUTATED_POLICY");
    expect(h.requests[0]?.tools.map(tool => tool.id)).toEqual(["read_fixture"]);
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.approvals).toHaveBeenCalled();
    await expect(h.api.startRole(h.target, role, "second attempt", h.lifetime.signal)).rejects.toThrow("fresh");
    await expect(h.api.start(h.target, "ordinary bypass", h.lifetime.signal)).rejects.toThrow();
    await expect(h.service.enqueue({ ...h.target, runId: started.runId, sessionId: h.target.sessionId as SessionId, content: "queue bypass" })).rejects.toThrow();
    const reopened = new ConversationService(new JsonConversationRepository(h.directory));
    const { SessionSchedulingService } = await import("../apps/desktop/src/main/services/session-scheduling-service");
    const { RunRegistry } = await import("../apps/desktop/src/main/services/run-registry");
    const recovered = new SessionSchedulingService(reopened, new RunRegistry());
    expect(await recovered.result(h.target, started.runId, owner)).toEqual({ outcome: "completed", text: "Exact final role report." });
    expect(await recovered.result(h.target, "unrelated-run", owner)).toEqual({ outcome: "unknown", text: "" });
  } finally { await h.dispose(); }
});

test("malicious role calls cannot bypass the execution-time allowlist", async () => {
  const h = await harness("denied");
  try {
    const started = await h.api.startRole(h.target, role, "Task", h.lifetime.signal);
    expect((await h.settle(started.runId)).outcome).toBe("failed");
    expect(h.write).not.toHaveBeenCalled();
    const conversation = await h.conversations.get(h.target.sessionId as SessionId);
    expect(conversation?.run?.error).toBeTruthy();
  } finally { await h.dispose(); }
});

test("implementation and review use the same persisted task workspace across fresh conversations and host restart", async () => {
  const h = await harness("success", true);
  try {
    const implementation = await h.api.startRole(h.target, role, "Implement", h.lifetime.signal);
    await h.settle(implementation.runId);
    const reviewTarget = await h.api.prepare!(h.target, "Review", true, { taskId: "task", workbenchId: "modera.kanban.workbench", workspace: "git-worktree" });
    expect(reviewTarget.sessionId).not.toBe(h.target.sessionId);
    const review = await h.api.startRole(reviewTarget, { ...role, id: "reviewer", prompt: "REVIEW_POLICY" }, "Review implementation", h.lifetime.signal);
    await vi.waitFor(async () => expect((await h.service.inspectScheduledTarget(reviewTarget, review.runId, owner)).busy).toBe(false));
    expect(h.requests.every(request => request.workspacePath === join(h.directory, "workspace-task"))).toBe(true);
    expect(await h.api.result!(reviewTarget, review.runId)).toEqual({ outcome: "completed", text: "Exact final role report." });
    const reopened = new ConversationService(new JsonConversationRepository(h.directory));
    const restored = new ScheduledWorkspaceService(reopened, () => undefined);
    expect(await restored.resolve("project", { owner, taskId: "task", workbenchId: "modera.kanban.workbench" })).toEqual({ kind: "git-worktree", path: join(h.directory, "workspace-task") });
  } finally { await h.dispose(); }
});

test.each(["stop", "signal", "owner", "disable"])("independent role runs stop on %s and reject forged ownership/run IDs", async reason => {
  const h = await harness("stall");
  try {
    const signal = new AbortController();
    const started = await h.api.startRole(h.target, role, "Task", signal.signal);
    await vi.waitFor(() => expect(h.requests.length).toBe(1));
    expect(await h.api.result!(h.target, started.runId)).toEqual({ outcome: "running", text: "" });
    await expect(h.service.stopScheduledRun("another-owner", h.target, started.runId)).rejects.toThrow("owned");
    await expect(h.service.scheduledRunResult("another-owner", h.target, started.runId)).rejects.toThrow("owned");
    await expect(h.service.inspectScheduledTarget(h.target, started.runId, "another-owner")).rejects.toThrow("owned");
    expect(() => h.api.stop({ ...h.target, authorizationProjectId: "other" }, started.runId)).toThrow();
    await expect(h.api.stop(h.target, "different-run")).rejects.toThrow("scope mismatch");
    if (reason === "stop") await h.api.stop(h.target, started.runId);
    if (reason === "signal") signal.abort();
    if (reason === "owner") h.lifetime.abort();
    if (reason === "disable") h.disable();
    await vi.waitFor(async () => expect((await h.conversations.get(h.target.sessionId as SessionId))?.run?.status).toBe("cancelled"));
    expect(await h.service.scheduledRunResult(owner, h.target, started.runId)).toEqual({ outcome: "cancelled", text: "" });
    await h.service.stopScheduledRun(owner, h.target, started.runId);
  } finally { await h.dispose(); }
});

test.each(["duration", "steps", "tokens"])("role %s limits terminate through the actual Agent engine", async limit => {
  const h = await harness(limit === "duration" ? "stall" : limit === "tokens" ? "tokens" : "success");
  try {
    const limits = limit === "duration" ? { maxDurationMs: 100 } : limit === "steps" ? { maxSteps: 1 } : { maxTokens: 1 };
    const started = await h.api.startRole(h.target, { ...role, limits }, "Task", h.lifetime.signal);
    expect((await h.settle(started.runId)).outcome).toBe("failed");
    const conversation = await h.conversations.get(h.target.sessionId as SessionId);
    expect(conversation?.run?.error).toMatch(limit === "duration" ? /最长运行时间/ : limit === "steps" ? /RUN_STEP_BUDGET_EXCEEDED/ : /RUN_TOKEN_BUDGET_EXCEEDED/);
  } finally { await h.dispose(); }
});

test("role launch rejects unavailable policies, unowned sessions, and concurrent/repeated starts", async () => {
  const h = await harness("stall");
  try {
    await expect(h.api.startRole(h.target, { ...role, tools: ["spawn_fixture"] }, "Task", h.lifetime.signal)).rejects.toThrow("not available");
    await expect(h.api.startRole(h.target, { ...role, limits: { maxSteps: -1 } }, "Task", h.lifetime.signal)).rejects.toThrow("Invalid");
    await expect(h.api.startRole(h.target, { ...role, selection: { ...selection, profileId: "external" } }, "Task", h.lifetime.signal)).rejects.toThrow("External Agent");
    await expect(h.api.startRole(h.target, { ...role, selection: { ...selection, model: "missing" } }, "Task", h.lifetime.signal)).rejects.toThrow();
    await expect(h.service.startScheduledRole("another-owner", h.target, role, "Task", h.lifetime.signal)).rejects.toThrow("unavailable");
    const ordinary = await h.conversations.create("independent");
    await expect(h.api.startRole({ ...h.target, sessionId: ordinary.id }, role, "Task", h.lifetime.signal)).rejects.toThrow("owned");
    const launch = h.api.startRole(h.target, role, "Task", h.lifetime.signal);
    await expect(h.api.startRole(h.target, role, "competing task", h.lifetime.signal)).rejects.toThrow("already starting");
    const started = await launch;
    await h.api.stop(h.target, started.runId);
    await h.settle(started.runId);
  } finally { await h.dispose(); }
});

test.each(["signal", "disable"])("revocation during model validation prevents role execution (%s)", async reason => {
  const h = await harness();
  try {
    const profile = await h.models.resolve("profile");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    // Resolution 1 builds the policy; 2 validates it; 3 is RunStartService's own validation.
    h.models.resolve.mockResolvedValueOnce(profile).mockResolvedValueOnce(profile).mockImplementationOnce(async () => { await gate; return profile; });
    const controller = new AbortController();
    const launch = h.api.startRole(h.target, role, "Task", controller.signal);
    const rejected = expect(launch).rejects.toThrow();
    await vi.waitFor(() => expect(h.models.resolve).toHaveBeenCalledTimes(4));
    if (reason === "signal") controller.abort();
    else h.disable();
    release();
    await rejected;
    expect(h.createAdapter).not.toHaveBeenCalled();
    expect(h.requests).toHaveLength(0);
    const conversation = await h.conversations.get(h.target.sessionId as SessionId);
    expect(conversation?.delegateExecution?.prompt).toBe(role.prompt);
    expect(conversation?.run).toBeUndefined();
  } finally { await h.dispose(); }
});
