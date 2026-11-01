import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ConversationExecutorDefinition,
  ModelRequest,
  PromptSection,
  RunEvent,
  ScheduledRunTarget,
  SessionEvent,
  SessionId,
} from "@anypal/contracts";
import {
  SessionEventJournal,
  ToolExecutor,
  ToolRegistry,
} from "@anypal/agent-host";
import { ConversationService } from "../src/main/services/conversation-service";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";
import { ExecutorCatalogService } from "../src/main/services/executor-catalog-service";
import { RunService } from "../src/main/services/run-service";

const selection = {
  profileId: "profile",
  model: "model",
  reasoningEffort: "none" as const,
};
const owner = "example.scheduler";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function harness(stall = false) {
  const directory = await mkdtemp(join(tmpdir(), "pal-executor-run-"));
  const conversations = new ConversationService(
    new JsonConversationRepository(directory),
  );
  const events: RunEvent[] = [];
  const journal: SessionEvent[] = [];
  const calls: {
    request: ModelRequest;
    sections: readonly PromptSection[];
    tools: readonly string[];
    catalog: readonly string[];
  }[] = [];
  const registry = new ToolRegistry();
  for (const id of ["read_fixture", "write_fixture"])
    registry.register("tools.provider", {
      definition: {
        id,
        title: id,
        description: id,
        inputSchema: { type: "object" },
        requiredPermissions: [],
      },
      execute: async () => "done",
    });
  const executor = new ToolExecutor(registry, async () => true, new Set());
  const definitions = new Map<string, ConversationExecutorDefinition>();
  for (const source of ["example.alpha", "other.beta"])
    definitions.set(source, {
      id: "worker",
      name: source,
      kind: "agent",
      revision: "1",
      role: {
        id: "worker",
        name: source,
        prompt: `${source} original instructions`,
        tools: ["read_fixture"],
        selection: { ...selection, model: "worker-model" },
      },
    });
  const enabled = new Set(definitions.keys());
  const catalog = new ExecutorCatalogService({
    sources: () =>
      [...enabled].map((id) => ({
        id: `${id}.source`,
        owner: id,
        content: {},
      })),
    invoke: async (source, operation) => {
      const value = definitions.get(source.replace(/\.source$/, ""))!;
      return operation === "resolve" ? value : [value];
    },
  });
  const resolve = vi.fn(catalog.resolve.bind(catalog));
  const available = vi.fn(() => true);
  const service = new RunService(
    conversations,
    {
      resolve: async (id: string) => ({
        id,
        enabled: true,
        name: "Test model",
        protocol: "openai-chat",
        baseUrl: "https://example.invalid",
        defaultModel: "model",
        models: ["model", "worker-model"],
        hasApiKey: true,
        updatedAt: "",
      }),
    } as never,
    new SessionEventJournal({
      list: async (id) => journal.filter((event) => event.sessionId === id),
      append: async (event) => {
        journal.push(event);
      },
    }),
    (event) => {
      events.push(event);
    },
    () => ({
      async *stream() {
        yield { type: "completed" };
      },
    }),
    executor,
    () => directory,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    (dependencies) => ({
      async *run(request) {
        calls.push({
          request,
          sections: (await dependencies.collectPromptSections?.(request)) ?? [],
          tools:
            dependencies.executor
              ?.definitions({ ...request })
              .map((tool) => tool.id) ?? [],
          catalog:
            dependencies.executor
              ?.catalog?.({ ...request })
              .map((tool) => tool.id) ?? [],
        });
        if (stall)
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(request.signal.reason);
            request.signal.addEventListener("abort", abort, { once: true });
            if (request.signal.aborted) abort();
          });
        yield { type: "text-delta", text: "Task result" };
        yield { type: "completed" };
      },
    }),
    undefined,
    available,
    available,
  );
  service.resolveExecutor = resolve;
  service.executorAvailable = catalog.available.bind(catalog);
  const targets: ScheduledRunTarget[] = [];
  const target = async (projectId = "project") => {
    const conversation = await conversations.create(projectId);
    await service.bindScheduledSource(conversation.id, {
      owner,
      taskId: conversation.id,
      workbenchId: "example.tasks",
      projectId: "project",
    });
    const value = {
      projectId,
      sessionId: conversation.id,
      selection,
      ...(projectId === "independent"
        ? { authorizationProjectId: "project" }
        : {}),
    };
    targets.push(value);
    return value;
  };
  const settle = async (value: ScheduledRunTarget) => {
    await vi.waitFor(() =>
      expect(service.isSessionBusy(value.sessionId)).toBe(false),
    );
    return conversations.get(value.sessionId as SessionId);
  };
  cleanup.push(async () => {
    for (const value of targets)
      service.cancelSession(value.sessionId as SessionId);
    for (const value of targets) await settle(value);
    await rm(directory, { recursive: true, force: true });
  });
  return {
    service,
    conversations,
    events,
    calls,
    definitions,
    enabled,
    resolve,
    available,
    target,
    settle,
  };
}

it("runs two unrelated executor sources with the same local ID through the ordinary frozen policy", async () => {
  const h = await harness();
  for (const source of ["example.alpha", "other.beta"]) {
    const target = await h.target();
    const executor = { source: `${source}.source`, id: "worker" };
    await h.service.startScheduledRun(
      owner,
      target,
      "First task",
      new AbortController().signal,
      { executor },
    );
    const first = await h.settle(target);
    expect(first?.executionBinding).toMatchObject({
      reference: executor,
      owner: source,
      revision: "1",
      execution: {
        prompt: `${source} original instructions`,
        toolIds: ["read_fixture"],
        selection: { model: "worker-model" },
      },
    });
    expect(h.calls.at(-1)?.tools).toEqual(["pal_tool_search", "pal_tool_call"]);
    expect(h.calls.at(-1)?.catalog).toEqual(["read_fixture"]);
    expect(
      h.calls
        .at(-1)
        ?.sections.some((section) =>
          section.text.includes(`${source} original instructions`),
        ),
    ).toBe(true);
    h.definitions.set(source, {
      ...h.definitions.get(source)!,
      revision: "2",
      role: {
        id: "worker",
        name: source,
        prompt: "Changed instructions",
        tools: "inherit",
      },
    });
    await h.service.startScheduledRun(
      owner,
      target,
      "Follow up",
      new AbortController().signal,
      { executor },
    );
    const next = await h.settle(target);
    expect(next?.executionBinding).toEqual(first?.executionBinding);
    expect(h.calls.at(-1)?.tools).toEqual(["pal_tool_search", "pal_tool_call"]);
    expect(h.calls.at(-1)?.catalog).toEqual(["read_fixture"]);
    expect(
      h.resolve.mock.calls.filter(
        ([reference]) => reference.source === executor.source,
      ),
    ).toHaveLength(1);
  }
});

it("retains ordinary default runs and requires delegation authority for selected or retained executors", async () => {
  const h = await harness();
  const ordinary = await h.target();
  h.available.mockReturnValue(false);
  await h.service.startScheduledRun(
    owner,
    ordinary,
    "Default task",
    new AbortController().signal,
  );
  expect((await h.settle(ordinary))?.executionBinding).toBeUndefined();
  const target = await h.target("independent");
  const options = { executor: { source: "other.beta.source", id: "worker" } };
  await expect(
    h.service.startScheduledRun(
      owner,
      target,
      "Denied",
      new AbortController().signal,
      options,
    ),
  ).rejects.toThrow("unavailable");
  h.available.mockReturnValue(true);
  await h.service.startScheduledRun(
    owner,
    target,
    "Allowed",
    new AbortController().signal,
    options,
  );
  await h.settle(target);
  expect(h.available).toHaveBeenCalledWith(owner, "project");
  h.available.mockReturnValue(false);
  await expect(
    h.service.startScheduledRun(
      owner,
      target,
      "No bypass",
      new AbortController().signal,
    ),
  ).rejects.toThrow("unavailable");
  await expect(
    h.service.startScheduledRun(
      "another.scheduler",
      ordinary,
      "Not owned",
      new AbortController().signal,
    ),
  ).rejects.toThrow("not owned");
});

it("rejects unavailable references and changing an established executor without falling back", async () => {
  const h = await harness();
  const target = await h.target();
  const options = {
    executor: { source: "example.alpha.source", id: "worker" },
  };
  h.enabled.delete("example.alpha");
  await expect(
    h.service.startScheduledRun(
      owner,
      target,
      "Unavailable",
      new AbortController().signal,
      options,
    ),
  ).rejects.toThrow("不可用");
  expect(
    (await h.conversations.get(target.sessionId as SessionId))?.messages,
  ).toEqual([]);
  h.enabled.add("example.alpha");
  await h.service.startScheduledRun(
    owner,
    target,
    "Available",
    new AbortController().signal,
    options,
  );
  await h.settle(target);
  await expect(
    h.service.startScheduledRun(
      owner,
      target,
      "Different executor",
      new AbortController().signal,
      { executor: { source: "other.beta.source", id: "worker" } },
    ),
  ).rejects.toThrow("新建会话");
  expect(h.calls).toHaveLength(1);
});

it("cancels the actual run with the caller lifetime and when its executor source becomes unavailable", async () => {
  const h = await harness(true);
  for (const cause of ["caller", "provider"] as const) {
    const target = await h.target();
    const lifetime = new AbortController();
    await h.service.startScheduledRun(owner, target, "Task", lifetime.signal, {
      executor: { source: "example.alpha.source", id: "worker" },
    });
    await vi.waitFor(() =>
      expect(
        h.calls.some((call) => call.request.sessionId === target.sessionId),
      ).toBe(true),
    );
    if (cause === "caller") lifetime.abort();
    else {
      h.enabled.delete("example.alpha");
      h.service.delegation.stopUnavailable();
    }
    expect((await h.settle(target))?.run?.status).toBe("cancelled");
  }
});
