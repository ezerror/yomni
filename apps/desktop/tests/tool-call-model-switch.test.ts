import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { expect, it } from "vitest";
import type {
  Context,
  Models,
  Model,
  SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-codex-responses";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type {
  ModelProfile,
  RunEvent,
  SessionEvent,
  SessionId,
} from "@anypal/contracts";
import {
  SessionEventJournal,
  ToolExecutor,
  ToolRegistry,
} from "@anypal/agent-host";
import { RunService } from "./fixtures/default-agent";
import { ConversationService } from "../src/main/services/conversation-service";
import { JsonConversationRepository } from "../src/main/infrastructure/json-conversation-repository";
import { ModelRuntimeFactory } from "../src/main/model/model-runtime-factory";
import { PiModelAdapter } from "../src/main/model/pi-model-adapter";

it("continues calling tools across account/API switches after closing and reopening saved history", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-model-switch-"));
  const calls: { protocol: string; body: any }[] = [];
  const executions: { id: string; turn: number }[] = [];
  const approvedNames: string[] = [];
  const errors: string[] = [];
  let turn = 0;
  let round = 0;
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      let bytes = Buffer.concat(chunks);
      if (request.headers["content-encoding"] === "zstd")
        bytes = zstdDecompressSync(bytes);
      const body = JSON.parse(bytes.toString());
      const protocol = request.url!.startsWith("/account") ? "account" : "api";
      calls.push({ protocol, body });
      expect(body.tools).toHaveLength(2);
      expect(JSON.stringify(body.tools)).not.toContain("Lookup fixture data");
      const router = body.tools.find(
        (tool: any) => (tool.function?.name ?? tool.name) === "pal_tool_call",
      );
      expect(router).toBeDefined();
      const searching = round === 0;
      const callName = searching ? "pal_tool_search" : "pal_tool_call";
      const routedInput = searching
        ? { query: "lookup" }
        : { tool: "lookup", input: { turn } };
      if (protocol === "api") {
        const requests = body.messages.flatMap(
          (message: any) => message.tool_calls ?? [],
        );
        const results = body.messages.filter(
          (message: any) => message.role === "tool",
        );
        expect(
          requests.every((call: any) => /^[a-zA-Z0-9_-]{1,64}$/.test(call.id)),
        ).toBe(true);
        expect(results.map((message: any) => message.tool_call_id)).toEqual(
          requests.map((call: any) => call.id),
        );
        expect(new Set(requests.map((call: any) => call.id)).size).toBe(
          requests.length,
        );
      } else {
        const requests = body.input.filter(
          (item: any) => item.type === "function_call",
        );
        const results = body.input.filter(
          (item: any) => item.type === "function_call_output",
        );
        expect(requests.map((item: any) => item.call_id)).toEqual(
          results.map((item: any) => item.call_id),
        );
        expect(
          requests.every(
            (item: any) =>
              item.call_id.length <= 64 &&
              (!item.id || item.id.startsWith("fc_")),
          ),
        ).toBe(true);
        if (turn >= 3) {
          expect(requests).toContainEqual(
            expect.objectContaining({
              call_id: `call_${"1".repeat(32)}`,
              id: `fc_${"1".repeat(50)}`,
            }),
          );
          expect(requests).toContainEqual(
            expect.objectContaining({ call_id: "call_api_2" }),
          );
        }
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const wantsTool = round++ < 2;
      if (protocol === "api") {
        const delta = wantsTool
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: searching ? `search_api_${turn}` : `call_api_${turn}`,
                  type: "function",
                  function: {
                    name: callName,
                    arguments: JSON.stringify(routedInput),
                  },
                },
              ],
            }
          : { content: `Finished ${turn}` };
        response.end(
          `data: ${JSON.stringify({ choices: [{ delta, finish_reason: wantsTool ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
        );
      } else {
        const item = wantsTool
          ? {
              type: "function_call",
              id: searching
                ? `fc_search_${turn}`
                : `fc_${String(turn).repeat(50)}`,
              call_id: searching
                ? `search_${turn}`
                : `call_${String(turn).repeat(32)}`,
              name: callName,
              arguments: JSON.stringify(routedInput),
            }
          : {
              type: "message",
              id: `msg_${turn}`,
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: `Finished ${turn}`,
                  annotations: [],
                },
              ],
            };
        const events = [
          { type: "response.created", response: { id: `resp_${turn}` } },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: wantsTool
              ? { ...item, arguments: "" }
              : { ...item, content: [] },
          },
          { type: "response.output_item.done", output_index: 0, item },
          {
            type: "response.completed",
            response: {
              id: `resp_${turn}`,
              status: "completed",
              output: [item],
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            },
          },
        ];
        response.end(
          events
            .map(
              (event) =>
                `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            )
            .join(""),
        );
      }
    } catch (error) {
      errors.push(String(error));
      if (!response.headersSent) response.writeHead(400);
      response.end(String(error));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const model: Model<"openai-codex-responses"> = {
    id: "fixture-account",
    name: "Fixture account",
    api: "openai-codex-responses",
    provider: "openai-codex",
    baseUrl: `${base}/account`,
    reasoning: false,
    input: ["text"],
    contextWindow: 100000,
    maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  // Inject fixture authentication only; use pi's real Codex Responses serializer,
  // transport and stream parser, rather than synthesizing PiModelAdapter events.
  const token = `fixture.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "offline-account" } })).toString("base64url")}.fixture`;
  const sdk = {
    streamSimple: (
      _model: unknown,
      context: Context,
      options: SimpleStreamOptions,
    ) =>
      streamSimple(model, normalizeContext(context), {
        ...options,
        apiKey: token,
        transport: "sse",
        cacheRetention: "none",
        maxRetries: 0,
      }),
  } as unknown as Models;
  const profiles: Record<string, ModelProfile & { apiKey: string }> = {
    account: {
      id: "account",
      name: "Account",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "",
      apiKey: "",
      hasApiKey: false,
      defaultModel: model.id,
      models: [model.id],
      connection: { kind: "account", accountId: "offline-account" },
      updatedAt: "",
    },
    api: {
      id: "api",
      name: "API",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: `${base}/api/v1`,
      apiKey: "fixture",
      hasApiKey: true,
      defaultModel: "fixture-api",
      models: ["fixture-api"],
      updatedAt: "",
    },
  };
  const factory = new ModelRuntimeFactory(() => ({
    adapter: async () => new PiModelAdapter(sdk, model, "none"),
  }));
  const registry = new ToolRegistry();
  for (let index = 0; index < 197; index++)
    registry.register("fixture.tools", {
      definition: {
        id: `a${String(index).padStart(3, "0")}`,
        title: `Other ${index}`,
        description: "Unused fixture operation",
        requiredPermissions: [],
        inputSchema: { type: "object" },
      },
      execute: async () => {
        throw new Error("The fixture only calls lookup");
      },
    });
  registry.register("fixture.tools", {
    definition: {
      id: "lookup",
      title: "Lookup",
      description: "Lookup fixture data",
      requiredPermissions: [],
      inputSchema: {
        type: "object",
        properties: { turn: { type: "number" } },
        required: ["turn"],
      },
    },
    execute: async (input, context) => {
      executions.push({
        id: context.toolCallId!,
        turn: (input as { turn: number }).turn,
      });
      return { found: (input as { turn: number }).turn };
    },
  });
  const sessionId = randomUUID() as SessionId;
  const journalEvents: SessionEvent[] = [];
  try {
    for (const protocol of ["account", "api", "account", "api"] as const) {
      turn++;
      round = 0;
      // Recreate the repository, conversation service, tool executor and run service
      // every time: aliases cannot depend on a previous process's in-memory state.
      const repository = new JsonConversationRepository(root);
      const conversations = new ConversationService(repository);
      const events: RunEvent[] = [];
      const runs = new RunService(
        conversations,
        { resolve: async (id: string) => profiles[id] } as never,
        new SessionEventJournal({
          list: async (id) =>
            journalEvents.filter((event) => event.sessionId === id),
          append: async (event) => {
            journalEvents.push(event);
          },
        }),
        (event) => events.push(event),
        (profile, input) => factory.create(profile, input),
        new ToolExecutor(registry, async (call) => {
          approvedNames.push(call.name);
          return true;
        }),
      );
      const before = calls.length;
      await runs.start({
        projectId: "fixture",
        sessionId,
        content: `Look up fixture ${turn}`,
        selection: {
          profileId: protocol,
          model: profiles[protocol]!.defaultModel,
          reasoningEffort: "none",
        },
      });
      await expect
        .poll(
          () =>
            events.some(
              (event) =>
                event.type === "run.completed" || event.type === "run.failed",
            ),
          { timeout: 10000 },
        )
        .toBe(true);
      expect(events.filter((event) => event.type === "run.failed")).toEqual([]);
      expect(errors).toEqual([]);
      expect(calls.length - before).toBe(3);
      expect(
        calls.slice(before).every((call) => call.protocol === protocol),
      ).toBe(true);
      const reopened = await new JsonConversationRepository(root).get(
        sessionId,
      );
      expect(reopened?.run?.status).toBe("completed");
      expect(
        reopened?.messages.filter((message) => message.role === "tool"),
      ).toHaveLength(turn * 2);
      expect(
        reopened?.messages
          .flatMap((message) => message.toolCalls ?? [])
          .find((call) => call.name === "lookup")?.id,
      ).toBe(`call_${"1".repeat(32)}|fc_${"1".repeat(50)}`);
      const file = await readFile(
        join(root, "conversations", `${sessionId}.json`),
        "utf8",
      );
      expect(file).toContain(`call_${"1".repeat(32)}|fc_${"1".repeat(50)}`);
    }
    expect(executions.map((call) => call.turn)).toEqual([1, 2, 3, 4]);
    expect(approvedNames).toEqual(["lookup", "lookup", "lookup", "lookup"]);
    expect(executions[0]!.id).toContain("|fc_");
    expect(executions[2]!.id).toContain("|fc_");
    expect(executions[1]!.id).toBe("call_api_2");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
