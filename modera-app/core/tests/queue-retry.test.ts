import { expect, it } from "vitest";
import type {
  AgentRuntimeFactory,
  Conversation,
  RunEvent,
  SessionId,
} from "@modera/contracts";
import { SessionEventJournal } from "@modera/agent-host";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { RunService } from "../apps/desktop/src/main/services/run-service";

it.each([false, true])(
  "retries once and runs legacy timing markers after the turn (%s)",
  async (legacySafeBoundary) => {
    const records = new Map<SessionId, Conversation>();
    const conversations = new ConversationService({
      list: async () => [...records.values()],
      get: async (id) => records.get(id) ?? null,
      save: async (value) => {
        records.set(value.id, structuredClone(value));
      },
    });
    const { id } = await conversations.create("p");
    const user = (id: string) => ({
      id,
      role: "user" as const,
      content: id,
      createdAt: "now",
    });
    await conversations.appendMessage(id, user("initial"), "p");
    await conversations.queueInput(id, "p", user("head"), () => true);
    await conversations.queueInput(
      id,
      "p",
      {
        ...user("tail"),
        queueTiming: legacySafeBoundary ? "safe-boundary" : "after-turn",
      },
      () => true,
    );
    let releaseProfile!: () => void;
    const profileGate = new Promise<void>((resolve) => {
      releaseProfile = resolve;
    });
    let profileEntered!: () => void;
    const profileStarted = new Promise<void>((resolve) => {
      profileEntered = resolve;
    });
    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const events: RunEvent[] = [];
    const seen: string[][] = [];
    const agent: AgentRuntimeFactory = () => ({
      async *run(request) {
        seen.push(request.messages.map((message) => message.id));
        await runGate;
        yield { type: "text-delta", text: "done" };
        yield { type: "completed" };
      },
    });
    const service = new RunService(
      conversations,
      {
        async resolve() {
          profileEntered();
          await profileGate;
          return {
            id: "profile",
            enabled: true,
            protocol: "openai-chat",
            models: ["fixture"],
            baseUrl: "https://fixture.invalid",
          };
        },
      } as never,
      new SessionEventJournal({ list: async () => [], append: async () => {} }),
      (event) => {
        events.push(event);
      },
      () => ({
        async *stream() {
          yield { type: "completed" };
        },
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      agent,
    );
    const input = {
      sessionId: id,
      projectId: "p",
      selection: {
        profileId: "profile",
        model: "fixture",
        reasoningEffort: "none" as const,
      },
    };
    const start = service.retryQueued(input);
    await profileStarted;
    await expect(
      service.deleteMessageTurn(id, "p", "initial", "revision"),
    ).rejects.toThrow("current task");
    await expect(service.retryQueued(input)).rejects.toThrow("启动");
    await expect(
      conversations.changeQueuedInput(id, "p", "head", { remove: true }),
    ).rejects.toThrow("being processed");
    await conversations.changeQueuedInput(id, "p", "tail", {
      content: "editable tail",
    });
    releaseProfile();
    try {
      await expect(start).resolves.toHaveProperty("runId");
      await expect(
        service.deleteMessageTurn(id, "p", "initial", "revision"),
      ).rejects.toThrow("current task");
      await expect(service.retryQueued(input)).rejects.toThrow("运行");
      expect(
        (await conversations.get(id))?.messages.map((message) => message.id),
      ).toEqual(["initial", "head"]);
      expect(
        (await conversations.get(id))?.pendingInputs?.map(
          (message) => message.content,
        ),
      ).toEqual(["editable tail"]);
    } finally {
      releaseRun();
    }
    await expect
      .poll(
        () => events.filter((event) => event.type === "run.completed").length,
      )
      .toBe(2);
    expect(seen[0]).toEqual(["initial", "head"]);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.at(-1)).toBe("tail");
    expect(
      (await conversations.get(id))?.messages.filter(
        (message) => message.id === "tail",
      ),
    ).toHaveLength(1);
    expect(
      (await conversations.get(id))?.messages.filter(
        (message) => message.id === "head",
      ),
    ).toHaveLength(1);
    expect(
      (await conversations.get(id))?.pendingInputs?.map(
        (message) => message.id,
      ),
    ).toEqual([]);
  },
);
