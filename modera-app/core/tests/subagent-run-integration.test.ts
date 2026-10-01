import { expect, test, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelAdapter,
  ModelRequest,
  RunEvent,
  SessionEvent,
  PluginPermission,
  ToolCall,
  ToolContext,
} from "@modera/contracts";
import {
  AgentPluginRuntime,
  SessionEventJournal,
  ToolExecutor,
  ToolRegistry,
} from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { RunService } from "./fixtures/default-agent";
import { builtPlugin } from "./built-plugin";
import { delegationExtension } from "../apps/desktop/src/main/plugins/delegation-extension";

const selection = {
  profileId: "profile",
  model: "test",
  reasoningEffort: "medium" as const,
};
async function harness(
  mode:
    "success" | "denied" | "parent-failure" | "cancel" | "timeout" = "success",
) {
  await builtPlugin("default-agent");
  const plugin = await builtPlugin("subagents");
  const directory = await mkdtemp(join(tmpdir(), "modera-subagents-"));
  if (mode === "timeout")
    await writeFile(
      join(directory, "roles.json"),
      JSON.stringify({
        revision: 1,
        roles: [
          {
            id: "explorer",
            name: "限时智能体",
            description: "限时查证",
            enabled: true,
            prompt: "Return evidence",
            limits: { maxDurationMs: 100 },
          },
        ],
      }),
    );
  const repository = new JsonConversationRepository(directory);
  const conversations = new ConversationService(repository);
  const parent = await conversations.create("project");
  const events: RunEvent[] = [];
  const journal: SessionEvent[] = [];
  const requests: ModelRequest[] = [];
  const lifetime = new AbortController();
  const registry = new ToolRegistry();
  const read = vi.fn(async () => ({ evidence: "child-read-evidence" }));
  const write = vi.fn(async () => "changed");
  registry.register("workspace", {
    definition: {
      id: "read_fixture",
      title: "Read",
      description: "Read fixture",
      inputSchema: { type: "object" },
      requiredPermissions: ["workspace.read"],
    },
    execute: read,
  });
  registry.register("workspace", {
    definition: {
      id: "write_fixture",
      title: "Write",
      description: "Write fixture",
      inputSchema: { type: "object" },
      requiredPermissions: ["workspace.write"],
    },
    execute: write,
  });
  const approvals = vi.fn(
    async (_call: ToolCall, _context: ToolContext) => true,
  );
  const executor = new ToolExecutor(
    registry,
    approvals,
    new Set<PluginPermission>([
      "runs.delegate",
      "workspace.read",
      "workspace.write",
    ]),
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let parentStep = 0;
  const adapter: ModelAdapter = {
    async *stream(request) {
      requests.push(
        structuredClone({
          ...request,
          signal: undefined,
        }) as unknown as ModelRequest,
      );
      if (request.sessionId === parent.id) {
        if (++parentStep === 1) {
          yield {
            type: "tool-call",
            id: "spawn-child",
            name: "subagent_spawn",
            input: {
              agent: "explorer",
              task: "Find child evidence",
              mode:
                mode === "parent-failure" || mode === "cancel"
                  ? "background"
                  : "foreground",
            },
          };
        } else if (mode === "parent-failure")
          throw new Error("fatal parent failure");
        else if (mode === "success" && parentStep === 2) {
          const children = (await conversations.list("project")).filter(
            (child) => child.delegationSource,
          );
          expect((await conversations.get(children[0]!.id))!.run?.status).toBe(
            "completed",
          );
          expect(
            request.messages.some((message) => message.delegationReport),
          ).toBe(true);
          yield {
            type: "tool-call",
            id: "parent-read",
            name: "read_fixture",
            input: {},
          };
        } else
          yield {
            type: "text-delta",
            text:
              parentStep === 2
                ? "Waiting for the worker."
                : "Reviewed child report.",
          };
      } else {
        if (
          mode === "cancel" ||
          mode === "parent-failure" ||
          mode === "timeout"
        )
          await Promise.race([
            gate,
            new Promise<void>((resolve) =>
              request.signal.addEventListener("abort", () => resolve(), {
                once: true,
              }),
            ),
          ]);
        request.signal.throwIfAborted();
        if (!request.messages.some((message) => message.role === "tool")) {
          yield {
            type: "tool-call",
            id: "child-call",
            name: mode === "denied" ? "write_fixture" : "read_fixture",
            input: {},
          };
        } else yield { type: "text-delta", text: "Verified child evidence." };
      }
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
      list: async (id) => journal.filter((event) => event.sessionId === id),
      append: async (event) => {
        journal.push(event);
      },
    }),
    (event) => {
      events.push(event);
    },
    () => adapter,
    executor,
    async (projectId, sessionId) =>
      join(
        directory,
        await conversations.workspaceSession(sessionId, projectId),
      ),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => !lifetime.signal.aborted,
  );
  const runtime = new AgentPluginRuntime(
    registry,
    () => !lifetime.signal.aborted,
    async () => directory,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [delegationExtension(() => service.delegation)],
  );
  runtime.add(plugin.source);
  await runtime.reconcile(new Set([plugin.source.manifest.id]));
  expect(
    runtime
      .list()
      .find((item) => item.manifest.id === plugin.source.manifest.id)?.state,
  ).toBe("active");
  const started = await service.start({
    projectId: "project",
    sessionId: parent.id,
    content: "Parent-private-history-marker. Delegate the evidence task.",
    selection,
  });
  return {
    directory,
    repository,
    conversations,
    parent,
    events,
    requests,
    read,
    write,
    approvals,
    started,
    service,
    release,
    async dispose() {
      release();
      service.cancelAll();
      lifetime.abort();
      await runtime.close();
      await service.closeObservationReplay();
      await vi.waitFor(() =>
        expect(
          events.filter((event) => event.type === "run.started").length,
        ).toBe(
          events.filter((event) =>
            ["run.completed", "run.failed", "run.cancelled"].includes(
              event.type,
            ),
          ).length,
        ),
      );
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("built subagent plugin runs an isolated child, persists its transcript and delivers exactly one report before parent completion", async () => {
  const h = await harness();
  try {
    await vi.waitFor(() =>
      expect(
        h.events.some(
          (event) =>
            event.type === "run.completed" && event.sessionId === h.parent.id,
        ),
      ).toBe(true),
    );
    const parent = (await h.conversations.get(h.parent.id))!;
    const children = (await h.conversations.list("project")).filter(
      (item) => item.delegationSource,
    );
    expect(children).toHaveLength(1);
    const child = (await h.conversations.get(children[0]!.id))!;
    expect(child.run?.status).toBe("completed");
    expect(child.title).toBe("探索智能体");
    expect(
      child.messages.some(
        (message) =>
          message.role === "tool" &&
          message.content.includes("child-read-evidence"),
      ),
    ).toBe(true);
    expect(
      child.messages.some((message) =>
        message.content.includes("Parent-private-history-marker"),
      ),
    ).toBe(false);
    const childRequests = h.requests.filter(
      (request) => request.sessionId === child.id,
    );
    expect(childRequests).toHaveLength(2);
    expect(
      childRequests.every((request) =>
        request.tools.every((tool) => tool.id === "read_fixture"),
      ),
    ).toBe(true);
    expect(
      childRequests[0]?.messages.some((message) =>
        message.content.includes("Investigate the assigned question"),
      ),
    ).toBe(true);
    expect(
      parent.messages.filter((message) => message.delegationReport),
    ).toHaveLength(1);
    expect(
      parent.messages.filter((message) => message.delegationReport)[0]?.content,
    ).toContain("Verified child evidence.");
    expect(parent.messages.at(-1)?.content).toBe("Reviewed child report.");
    expect(childRequests[0]?.workspacePath).toBe(
      join(h.directory, h.parent.id),
    );
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(h.write).not.toHaveBeenCalled();
    expect(
      h.approvals.mock.calls.some((call) => call[1].sessionId === child.id),
    ).toBe(true);
    const parentRead = h.approvals.mock.calls.find(
      (call) => call[0].id === "parent-read",
    );
    expect(parentRead?.[1].userMessage?.text).toContain(
      "Parent-private-history-marker",
    );
    expect(parentRead?.[1].userMessage?.text).not.toContain("Subagent report");
    await expect(
      h.service.start({
        projectId: "project",
        sessionId: child.id,
        content: "bypass",
        selection,
      }),
    ).rejects.toThrow("主智能体");
    const reopened = new ConversationService(
      new JsonConversationRepository(h.directory),
    );
    await reopened.interruptActiveRuns();
    expect(
      (await reopened.list("project")).find((item) => item.id === child.id)
        ?.delegationSource?.parentSessionId,
    ).toBe(h.parent.id);
    expect((await reopened.get(child.id))?.messages).toEqual(child.messages);
  } finally {
    await h.dispose();
  }
}, 15000);

test("a malicious child cannot call a write tool hidden by its execution policy", async () => {
  const h = await harness("denied");
  try {
    await vi.waitFor(() =>
      expect(
        h.events.some(
          (event) =>
            event.type === "run.completed" && event.sessionId === h.parent.id,
        ),
      ).toBe(true),
    );
    expect(h.write).not.toHaveBeenCalled();
    const parent = (await h.conversations.get(h.parent.id))!;
    expect(
      parent.messages.find((message) => message.delegationReport)?.content,
    ).toContain("failed");
    const child = (await h.conversations.list("project")).find(
      (item) => item.delegationSource,
    )!;
    expect(child.run?.status).toBe("failed");
  } finally {
    await h.dispose();
  }
}, 15000);

test("configured duration stops a stalled child and reports an explicit timeout failure", async () => {
  const h = await harness("timeout");
  try {
    await vi.waitFor(async () => {
      const child = (await h.conversations.list("project")).find(
        (item) => item.delegationSource,
      );
      expect(child?.run?.status).toBe("failed");
    });
    const child = (await h.conversations.list("project")).find(
      (item) => item.delegationSource,
    )!;
    expect(child.run?.error).toContain("超过最长运行时间");
    await vi.waitFor(async () =>
      expect((await h.conversations.get(h.parent.id))?.run?.status).toBe(
        "completed",
      ),
    );
    expect(
      (await h.conversations.get(h.parent.id))?.messages.find(
        (message) => message.delegationReport,
      )?.content,
    ).toContain("超过最长运行时间");
  } finally {
    await h.dispose();
  }
}, 15000);

test.each(["parent-failure", "cancel"] as const)(
  "%s settles both parent and child without leftover execution",
  async (mode) => {
    const h = await harness(mode);
    try {
      await vi.waitFor(() =>
        expect(
          h.requests.some((request) => request.sessionId !== h.parent.id),
        ).toBe(true),
      );
      if (mode === "cancel") h.service.cancel(h.started.runId);
      await vi.waitFor(async () => {
        const items = await h.conversations.list("project");
        expect(items).toHaveLength(2);
        expect(
          items.every(
            (item) =>
              item.run && ["failed", "cancelled"].includes(item.run.status),
          ),
        ).toBe(true);
      });
      expect((await h.conversations.get(h.parent.id))?.run?.status).toBe(
        mode === "cancel" ? "cancelled" : "failed",
      );
    } finally {
      await h.dispose();
    }
  },
  15000,
);
