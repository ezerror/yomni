import { expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Conversation,
  PluginContributions,
  SessionEvent,
  SessionId,
  ScheduledRunTarget,
  ModelAdapter,
} from "@modera/contracts";
import { SessionEventJournal } from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { RunService } from "./fixtures/default-agent";
import { builtPlugin } from "./built-plugin";

test("scheduler captures a live model, launches through RunService and reconciles completion", async () => {
  await builtPlugin("default-agent");
  const built = await builtPlugin("scheduler");
  const storagePath = await mkdtemp(join(tmpdir(), "modera-schedule-run-"));
  const values = new Map<SessionId, Conversation>();
  const events: SessionEvent[] = [];
  const conversations = new ConversationService({
    list: async () => [...values.values()],
    get: async (id) => values.get(id) ?? null,
    save: async (value) => {
      values.set(value.id, structuredClone(value));
    },
  });
  const conversation = await conversations.create("project");
  const scope = new AbortController();
  let contributions: PluginContributions | void;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let invocations = 0;
  const adapter: ModelAdapter = {
    async *stream() {
      if (++invocations === 1) await gate;
      yield { type: "text-delta", text: "Task complete" };
      yield { type: "completed" };
    },
  };
  const service = new RunService(
    conversations,
    {
      resolve: async () => ({
        id: "profile",
        enabled: true,
        name: "Test",
        protocol: "openai-chat",
        baseUrl: "https://example.invalid",
        defaultModel: "test",
        models: ["test"],
        hasApiKey: true,
        apiKey: "fixture",
        updatedAt: "",
      }),
    } as never,
    new SessionEventJournal({
      list: async (id) => events.filter((event) => event.sessionId === id),
      append: async (event) => {
        events.push(event);
      },
    }),
    () => {},
    () => adapter,
    undefined,
    () => storagePath,
    undefined,
    undefined,
    undefined,
    async (event) => {
      await contributions?.runCompleted?.(event, {
        signal: scope.signal,
        generate: async () => "",
      });
    },
  );
  try {
    contributions = await built.module.activate({
      pluginId: built.source.manifest.id,
      storagePath,
      signal: scope.signal,
      grantedPermissions: new Set(built.source.manifest.permissions),
      scheduling: {
        target: async (projectId, sessionId, selection) => ({
          projectId,
          sessionId,
          selection,
        }),
        prepare: async (target) => ({
          ...target,
          sessionId:
            target.sessionId ||
            (await conversations.create(target.projectId)).id,
        }),
        capture: async (context) => service.captureScheduledTarget(context),
        inspect: (target, runId) =>
          service.inspectScheduledTarget(target, runId),
        start: (target, prompt, signal) => {
          signal.throwIfAborted();
          return service.start({
            ...target,
            sessionId: target.sessionId as SessionId,
            content: prompt,
          });
        },
      },
    });
    const selection = {
      profileId: "profile",
      model: "test",
      reasoningEffort: "medium" as const,
    };
    const started = await service.start({
      projectId: "project",
      sessionId: conversation.id,
      content: "Create a schedule",
      selection,
    });
    const context = {
      projectId: "project",
      sessionId: conversation.id,
      runId: started.runId,
      signal: scope.signal,
    };
    const tool = contributions!.tools![0]!;
    const created = (await tool.execute(
      {
        action: "create",
        title: "Check",
        prompt: "Scheduled follow-up",
        at: new Date(Date.now() + 1000).toISOString(),
      },
      context,
    )) as { job: { target: ScheduledRunTarget } };
    expect(created.job.target.selection).toEqual(selection);
    expect(
      await service.inspectScheduledTarget(
        await service.captureScheduledTarget(context),
        started.runId,
      ),
    ).toEqual({ busy: true, outcome: "running", runId: started.runId });
    release();
    await vi.waitFor(
      async () => {
        const result = (await tool.execute({ action: "list" }, context)) as {
          jobs: { status: string; history: { outcome: string }[] }[];
        };
        expect(result.jobs[0]!.status).toBe("completed");
        expect(result.jobs[0]!.history.map((item) => item.outcome)).toEqual([
          "started",
          "completed",
        ]);
      },
      { timeout: 8000, interval: 50 },
    );
    expect(invocations).toBe(2);
    const persisted = await conversations.get(conversation.id);
    expect(
      persisted!.messages
        .filter((message) => message.role === "user")
        .map((message) => message.content),
    ).toEqual(["Create a schedule"]);
    const scheduled = [...values.values()].find(
      (item) => item.id !== conversation.id,
    );
    expect(
      scheduled?.messages
        .filter((message) => message.role === "user")
        .map((message) => message.content),
    ).toEqual(["Scheduled follow-up"]);
    await expect(
      service.inspectScheduledTarget({
        ...created.job.target,
        projectId: "another",
      }),
    ).rejects.toThrow("unavailable");
  } finally {
    release();
    scope.abort();
    service.cancelAll();
    await service.closeObservationReplay();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await rm(storagePath, { recursive: true, force: true });
  }
}, 15000);
