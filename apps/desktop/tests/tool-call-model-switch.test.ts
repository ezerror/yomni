import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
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
  PluginContext,
  RunEvent,
  SessionEvent,
  SessionId,
} from "@yomni/contracts";
import type { ToolContribution } from "@yomni/contracts";
import { createToolProvider } from "@yomni/plugin-sdk/tool-provider";
import { attachRunOwner } from "./fixtures/run-owner";
import {
  PiModelAdapter,
  modelInferenceService,
  streamModelInference,
} from "@yomni/model-transport";
import { parsePluginManifest } from "@yomni/plugin-host";
import {
  MODEL_INFERENCE_CONTRACT,
  type ModelInferenceRequest,
} from "@yomni/contracts/model-inference";
import { modelOwnerFixture } from "./fixtures/model-owner";
import {
  startConversationRuntime,
  type ConversationOwnerFixture,
} from "./fixtures/conversation-runtime";

it("continues calling tools across account/API switches after closing and reopening saved history", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-model-switch-"));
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
        (tool: any) => (tool.function?.name ?? tool.name) === "yomni_tool_call",
      );
      expect(router).toBeDefined();
      const searching = round === 0;
      const callName = searching ? "yomni_tool_search" : "yomni_tool_call";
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
  const profiles: Record<string, ModelProfile> = {
    account: {
      id: "account",
      name: "Account",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "",
      hasApiKey: false,
      defaultModel: model.id,
      models: [model.id],
      connection: { kind: "account", accountId: "offline-account" },
      updatedAt: new Date().toISOString(),
    },
    api: {
      id: "api",
      name: "API",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: `${base}/api/v1`,
      hasApiKey: true,
      defaultModel: "fixture-api",
      models: ["fixture-api"],
      updatedAt: new Date().toISOString(),
    },
  };
  const models = await modelOwnerFixture(join(root, "models"));
  profiles.api = await models.client.save({
    name: "API",
    protocol: "openai-chat",
    baseUrl: `${base}/api/v1`,
    apiKey: "fixture",
    models: ["fixture-api"],
    defaultModel: "fixture-api",
  });
  const accountOwner = "example.account-provider";
  models.runtime.add({
    manifest: parsePluginManifest({
      id: accountOwner,
      name: "Offline account protocol fixture",
      version: "1.0.0",
      apiVersion: 1,
      main: "embedded",
      permissions: ["yomni.models.providers.publish", "yomni.models.generate"],
      declarations: {},
      consumes: {
        registry: {
          contract: "yomni.models.providers",
          apiVersion: 1,
          autoBind: true,
        },
      },
      provides: { [accountOwner + ".inference"]: MODEL_INFERENCE_CONTRACT },
    }),
    load: async () => ({
      activate: async (host) => {
        await host.services!.registry!.call("publish", {
          id: "accounts",
          kind: "account",
          profiles: [profiles.account],
          service: {
            id: accountOwner + ".inference",
            ...MODEL_INFERENCE_CONTRACT,
          },
        });
        return {
          services: {
            [accountOwner + ".inference"]: modelInferenceService(
              (raw, context) =>
                streamModelInference(
                  new PiModelAdapter(sdk, model, "none"),
                  raw as ModelInferenceRequest,
                  context.signal,
                ),
            ),
          },
        };
      },
    }),
  });
  models.enabled.add(accountOwner);
  await models.runtime.reconcile(models.enabled);
  let conversationOwner: ConversationOwnerFixture | undefined;
  const tools: ToolContribution[] = [];
  for (let index = 0; index < 197; index++)
    tools.push({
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
  tools.push({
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
  try {
    for (const protocol of ["account", "api", "account", "api"] as const) {
      turn++;
      round = 0;
      // Reopen the independent owners each turn; protocol aliases cannot depend
      // on a previous process's in-memory state.
      conversationOwner = await startConversationRuntime({
        root: join(root, "conversations"),
      });
      const conversations = conversationOwner.conversations;
      if (turn === 1)
        await conversationOwner.seed({
          id: sessionId,
          projectId: "fixture",
          title: "Switch protocols",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messages: [],
        });
      const chosen = profiles[protocol]!;
      const owner = await attachRunOwner(conversationOwner, {
        profile: chosen,
        resolveProfile: (id: string) => models.client.resolve(id),
        adapter: models.client.createAdapter(chosen, {
          selection: {
            profileId: chosen.id,
            model: chosen.defaultModel,
            reasoningEffort: "none",
          },
        } as never),
        sources: [
          {
            manifest: {
              id: "fixture.tools",
              name: "Fixture tools",
              version: "1",
              apiVersion: 1,
              main: "test",
              permissions: [],
              declarations: {},
              tools: tools.map((tool) => tool.definition),
              provides: {
                "fixture.tools.provider": {
                  contract: "yomni.tools.provider",
                  apiVersion: 1,
                  transport: "reference",
                },
              },
              consumes: {
                toolAuthorizations: {
                  contract: "yomni.tools.authorizations",
                  apiVersion: 1,
                  transport: "reference",
                  optional: true,
                  autoBind: true,
                  bindingMode: "dynamic",
                },
              },
            },
            load: async () => ({
              activate: async (host: PluginContext) => ({
                services: {
                  "fixture.tools.provider": createToolProvider(host, tools),
                },
              }),
            }),
          },
        ],
      });
      if (!(await owner.workflow.get(sessionId))?.workspaceBinding) {
        const resource = await owner.resources.allocate();
        await owner.workflow.setWorkspaceBinding(sessionId, "fixture", {
          resourceId: resource.id,
          path: resource.path,
        });
      }
      const runs = owner.service,
        events = owner.events;
      let finished = false;
      const approving = (async () => {
        while (!finished) {
          const snapshot = await owner.tools.approvals();
          for (const item of snapshot.pending) {
            approvedNames.push(item.call.name);
            await owner.tools.resolveApproval(item.id, true);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      })();
      const before = calls.length;
      try {
        await runs.start({
          projectId: "fixture",
          sessionId,
          content: `Look up fixture ${turn}`,
          selection: {
            profileId: profiles[protocol]!.id,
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
      } finally {
        finished = true;
        await approving;
      }
      expect(events.filter((event) => event.type === "run.failed")).toEqual([]);
      expect(errors).toEqual([]);
      expect(calls.length - before).toBe(3);
      expect(
        calls.slice(before).every((call) => call.protocol === protocol),
      ).toBe(true);
      await conversationOwner.close();
      conversationOwner = await startConversationRuntime({
        root: join(root, "conversations"),
      });
      const reopened = await conversationOwner.conversations.get(sessionId);
      expect(reopened?.run?.status).toBe("completed");
      expect(
        reopened?.messages.filter((message) => message.role === "tool"),
      ).toHaveLength(turn * 2);
      expect(
        reopened?.messages
          .flatMap((message) => message.toolCalls ?? [])
          .find((call) => call.name === "lookup")?.id,
      ).toBe(`call_${"1".repeat(32)}|fc_${"1".repeat(50)}`);
      expect(JSON.stringify(reopened)).toContain(
        `call_${"1".repeat(32)}|fc_${"1".repeat(50)}`,
      );
      await conversationOwner.close();
      conversationOwner = undefined;
    }
    expect(executions.map((call) => call.turn)).toEqual([1, 2, 3, 4]);
    expect(approvedNames).toEqual(["lookup", "lookup", "lookup", "lookup"]);
    expect(executions[0]!.id).toContain("|fc_");
    expect(executions[2]!.id).toContain("|fc_");
    expect(executions[1]!.id).toBe("call_api_2");
  } finally {
    await conversationOwner?.close();
    await models.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
