import { describe, expect, it } from "vitest";
import { PluginRuntime } from "@anypal/plugin-host";
import type {
  PluginContext,
  PluginManifest,
  ServiceHandle,
  SessionId,
} from "@anypal/contracts";
import { conversationDataSource } from "../src/main/plugins/embedded/conversation-data";
import type { ConversationService } from "../src/main/services/conversation-service";

describe("embedded conversation service provider", () => {
  it("uses ordinary binding, permission and project checks", async () => {
    const conversation = {
      id: "session" as SessionId,
      projectId: "one",
      title: "Example",
      updatedAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      delegationSource: {
        owner: "example.agent",
        parentSessionId: "parent" as SessionId,
        parentRunId: "parent-run",
        parentToolCallId: "call",
        agentId: "agent",
        agentName: "Researcher",
      },
      messages: [
        {
          id: "message",
          role: "user" as const,
          content: "hello",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    let created: ((value: typeof conversation) => void) | undefined;
    const provider = conversationDataSource({
      onCreated(listener: (value: typeof conversation) => void) {
        created = listener;
        return () => {
          created = undefined;
        };
      },
      list: async (projectId: string) =>
        projectId === "one" ? [conversation] : [],
      get: async (id: SessionId) =>
        id === conversation.id ? conversation : null,
    } as unknown as ConversationService);
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "test-storage",
    );
    let handles: PluginContext["services"];
    const consumerManifest: PluginManifest = {
      apiVersion: 1,
      id: "example.track",
      name: "Track",
      version: "1.0.0",
      main: "test",
      permissions: ["pal.history.read", "pal.runs.observe"],
      declarations: {},
      consumes: {
        history: {
          contract: "pal.conversations.history",
          apiVersion: 1,
          autoBind: true,
        },
        events: {
          contract: "pal.conversations.events",
          apiVersion: 1,
          autoBind: true,
        },
      },
    };
    runtime.add(provider.source);
    runtime.add({
      manifest: consumerManifest,
      async load() {
        return {
          async activate(context) {
            handles = context.services;
          },
        };
      },
    });
    try {
      await runtime.reconcile(
        new Set([provider.source.manifest.id, consumerManifest.id]),
      );
      expect(
        runtime.available(consumerManifest.id, "one"),
        JSON.stringify(runtime.list()),
      ).toBe(true);
      const history = handles?.history as ServiceHandle;
      const snapshot = (await history.call(
        "snapshot",
        { sessionId: "session" },
        { projectId: "one" },
      )) as { messages: { text: string }[] };
      expect(snapshot.messages[0]?.text).toBe("hello");
      const frontendHandle = runtime.serviceHandle(
        consumerManifest.id,
        "history",
        "one",
      );
      expect(
        await frontendHandle.call("list", {}, { projectId: "one" }),
      ).toHaveLength(1);
      expect(() =>
        runtime.serviceHandle(consumerManifest.id, "undeclared", "one"),
      ).toThrow();
      await expect(
        history.call(
          "snapshot",
          { sessionId: "session" },
          { projectId: "two" },
        ),
      ).rejects.toThrow(/unavailable/i);
      expect(
        await history.call(
          "inheritedOrigins",
          {
            sessionId: "session",
            text: "hello",
          },
          { projectId: "one", sessionId: "session" },
        ),
      ).toEqual({ sessionIds: [] });
      for (const scope of [
        { projectId: "one" },
        { projectId: "one", sessionId: "another" },
        { projectId: "two", sessionId: "session" },
      ])
        await expect(
          history.call(
            "inheritedOrigins",
            {
              sessionId: "session",
              text: "hello",
            },
            scope,
          ),
        ).rejects.toThrow();
      created?.(conversation);
      provider.publishRunEvent({
        type: "run.started",
        sessionId: "session" as SessionId,
        runId: "run" as never,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const page = (await handles?.events?.call(
        "since",
        { cursor: 0 },
        { projectId: "one" },
      )) as { events: { type: string; occurredAt: string }[] };
      expect(page.events.map((event) => event.type)).toEqual([
        "agent.created",
        "run.started",
      ]);
      expect(page.events[0]?.occurredAt).toBe(conversation.createdAt);
    } finally {
      await runtime.close();
    }
  });
  it("can resolve a declared service alias to the same plugin provider", async () => {
    const runtime = new PluginRuntime(
      [],
      () => true,
      async () => "test-storage",
    );
    runtime.add({
      manifest: {
        apiVersion: 1,
        id: "example.self",
        name: "Self",
        version: "1.0.0",
        main: "test",
        permissions: [],
        declarations: {},
        provides: {
          "example.self.data": { contract: "example.data", apiVersion: 1 },
        },
        consumes: {
          self: {
            contract: "example.data",
            apiVersion: 1,
            autoBind: true,
            optional: true,
          },
        },
      },
      async load() {
        return {
          async activate() {
            return {
              services: {
                "example.self.data": {
                  contract: "example.data",
                  apiVersion: 1,
                  methods: {
                    get: {
                      async call() {
                        return { value: 7 };
                      },
                    },
                  },
                },
              },
            };
          },
        };
      },
    });
    try {
      await runtime.reconcile(new Set(["example.self"]));
      expect(
        await runtime.serviceHandle("example.self", "self").call("get", {}),
      ).toEqual({ value: 7 });
      expect(
        await runtime.serviceHandle("example.self", "self", "").call("get", {}),
      ).toEqual({ value: 7 });
    } finally {
      await runtime.close();
    }
  });
});
