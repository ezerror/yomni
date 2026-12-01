import { createServer } from "node:http";
import { EventEmitter, on } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import type {
  PluginContext,
  ServiceCallContext,
} from "@yomni/contracts/plugin";
import type {
  ModelProfile,
  ModelProtocol,
} from "@yomni/contracts/model-profiles";
import { MODEL_WORKER_TRANSPORT_CONTRACT } from "@yomni/contracts/model-background-transport";
import { ApiBackgroundTransport } from "../src/background-transport";
import { test as testEndpoint } from "../src/configuration";
import { anthropicStart, anthropicStream } from "./fixtures/model-streams";

type Wire = Record<string, any>;
type Client = "anthropic-messages" | "openai-responses";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function providerTurn(
  protocol: ModelProtocol,
  finished: boolean,
  options?: {
    calls?: { id: string; name: string; args: Record<string, unknown> }[];
    text?: string;
  },
) {
  const calls =
    options?.calls ??
    ["a", "b"].map((id, index) => ({
      id,
      name: "lookup",
      args: { index },
    }));
  const text = options?.text ?? "Both recorded results were read.";
  if (protocol === "openai-chat") {
    const tools = calls.map((call, index) => ({
      index,
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
    return (
      [
        {
          choices: [
            { delta: finished ? { content: text } : { tool_calls: tools } },
          ],
        },
        {
          choices: [
            { delta: {}, finish_reason: finished ? "stop" : "tool_calls" },
          ],
        },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join("") + "data: [DONE]\n\n"
    );
  }
  if (protocol === "anthropic-messages") {
    const blocks = finished
      ? [
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text },
          },
          { type: "content_block_stop", index: 0 },
        ]
      : calls.flatMap((call, index) => [
          {
            type: "content_block_start",
            index,
            content_block: {
              type: "tool_use",
              id: call.id,
              name: call.name,
              input: {},
            },
          },
          {
            type: "content_block_delta",
            index,
            delta: {
              type: "input_json_delta",
              partial_json: JSON.stringify(call.args),
            },
          },
          { type: "content_block_stop", index },
        ]);
    return anthropicStream([
      anthropicStart,
      ...blocks,
      {
        type: "message_delta",
        delta: {
          stop_reason: finished ? "end_turn" : "tool_use",
          stop_sequence: null,
        },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]);
  }
  const items = finished
    ? [
        {
          type: "message",
          role: "assistant",
          id: "msg_1",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ]
    : calls.map((call) => ({
        type: "function_call",
        id: `fc_${call.id}`,
        call_id: call.id,
        name: call.name,
        arguments: JSON.stringify(call.args),
        status: "completed",
      }));
  const response = {
    id: "resp_1",
    object: "response",
    status: "completed",
    output: items,
    usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
  };
  return anthropicStream([
    {
      type: "response.created",
      response: { ...response, status: "in_progress", output: [] },
    },
    ...items.flatMap((item, index) => [
      {
        type: "response.output_item.added",
        output_index: index,
        item: { ...item, arguments: "", content: [], status: "in_progress" },
      },
      ...(finished
        ? [
            {
              type: "response.content_part.added",
              item_id: item.id,
              output_index: index,
              content_index: 0,
              part: { type: "output_text", text: "", annotations: [] },
            },
            {
              type: "response.output_text.delta",
              item_id: item.id,
              output_index: index,
              content_index: 0,
              delta: text,
            },
          ]
        : [
            {
              type: "response.function_call_arguments.delta",
              item_id: item.id,
              output_index: index,
              delta: JSON.stringify(calls[index]?.args),
            },
          ]),
      { type: "response.output_item.done", output_index: index, item },
    ]),
    { type: "response.completed", response },
  ]);
}

async function fixture(
  protocol: ModelProtocol,
  modelConfigurations?: ModelProfile["modelConfigurations"],
  respond?: (path: string, body: Wire) => string,
  status = 200,
) {
  const requests: { path: string; headers: Wire; body: Wire }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url!,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res
      .writeHead(status, {
        "content-type": status === 200 ? "text/event-stream" : "application/json",
      })
      .end(
        respond?.(req.url!, requests.at(-1)!.body) ??
          providerTurn(protocol, requests.length > 1),
      );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const profile = {
    id: "connection",
    enabled: true,
    models: ["selected"],
    protocol,
    baseUrl,
    updatedAt: "now",
    modelConfigurations,
  };
  const signal = new AbortController().signal;
  const profileEvents = new EventEmitter();
  const host = {
    pluginId: "api-owner",
    signal,
    services: {
      profiles: {
        subscribe: (_name: string, scope: { signal: AbortSignal }) =>
          on(profileEvents, "changed", { signal: scope.signal }),
      },
      selection: {
        call: async () => ({
          profile,
          provider: {
            owner: "api-owner",
            id: "api",
            workerTransport: {
              id: "api-owner.worker-transport",
              ...MODEL_WORKER_TRANSPORT_CONTRACT,
            },
          },
        }),
      },
      credentials: { call: async () => ({ profile, apiKey: "upstream-only" }) },
    },
  } as unknown as PluginContext;
  const gateway = new ApiBackgroundTransport(host);
  const scope = {
    signal,
    ownerSignal: signal,
    callerAuthority: {
      signal,
      available: () => true,
      grantedPermissions: ["yomni.models.generate", "yomni.models.write"],
    },
  } as unknown as ServiceCallContext;
  cleanups.push(() => gateway.close());
  return {
    requests,
    changeProfile: (patch: Partial<typeof profile>) => {
      Object.assign(profile, patch);
      profileEvents.emit("changed");
    },
    profile,
    baseUrl,
    probe: (route: {
      protocol: Client | "model-adapter";
      endpoint?: { baseUrl: string; model?: string } | null;
    }) =>
      testEndpoint(
        host,
        {
          profileId: profile.id,
          baseUrl,
          protocol,
          model: "selected",
          seedModels: [],
          harnessRoute: route,
        },
        scope,
        gateway,
      ),
    lease: (client: Client) =>
      gateway.lease(
        { profileId: profile.id, model: "selected", protocol: client },
        scope,
      ),
  };
}

describe("provider-owned native harness endpoints", () => {
  it.each(["model-adapter", "openai-responses", "anthropic-messages"] as const)(
    "settings verifies %s streaming through the same endpoint and pairs a synthetic read result",
    async (protocol) => {
      const f = await fixture("openai-chat", {}, (path, body) => {
        const upstream = path.includes("/alt/")
          ? "anthropic-messages"
          : "openai-chat";
        const result = JSON.stringify(body).match(/probe-[0-9a-f]{16}/)?.[0];
        return providerTurn(upstream, !!result, {
          calls: [{ id: "read-1", name: "read_probe_value", args: {} }],
          ...(result ? { text: result } : {}),
        });
      });
      Object.assign(f.profile.modelConfigurations!, {
        selected: {
          protocolEndpoints: {
            "anthropic-messages": {
              baseUrl: f.baseUrl.replace("/v1", "/alt/v1"),
              model: "wire-alias",
            },
          },
        },
      });
      const result = await f.probe({ protocol });
      expect(result.routeCheck).toBe("passed");
      expect(f.requests).toHaveLength(2);
      for (const r of f.requests) {
        expect(r.path).toBe(
          protocol === "anthropic-messages"
            ? "/alt/v1/messages"
            : "/v1/chat/completions",
        );
        expect(r.body.model).toBe(
          protocol === "anthropic-messages" ? "wire-alias" : "selected",
        );
        expect(r.body.stream).toBe(true);
      }
    },
  );
  it("distinguishes ignored calls, mismatched results and an invalid alternate endpoint", async () => {
    let askForTool = false;
    const f = await fixture("openai-chat", {}, (_path, body) => {
      const hasResult = body.messages.some(
        (item: Wire) => item.role === "tool",
      );
      return providerTurn("openai-chat", !askForTool || hasResult, {
        calls: [{ id: "call", name: "read_probe_value", args: {} }],
        text: "unrelated",
      });
    });
    expect(
      (
        await f.probe({
          protocol: "openai-responses",
          endpoint: { baseUrl: "https://another.test/v1" },
        })
      ).routeCheck,
    ).toBe("endpoint");
    expect(f.requests).toHaveLength(0);
    expect((await f.probe({ protocol: "openai-responses" })).routeCheck).toBe(
      "tool-call",
    );
    askForTool = true;
    expect((await f.probe({ protocol: "openai-responses" })).routeCheck).toBe(
      "tool-result",
    );
  });
  const pairs: [Client, ModelProtocol][] = [
    ["anthropic-messages", "openai-chat"],
    ["openai-responses", "openai-chat"],
    ["anthropic-messages", "openai-responses"],
    ["openai-responses", "anthropic-messages"],
  ];
  it.each(pairs)(
    "%s → %s carries concurrent same-name calls and their distinct results",
    async (client, upstream) => {
      const f = await fixture(upstream);
      const lease = await f.lease(client);
      const anthropic = client === "anthropic-messages";
      const url =
        lease.baseUrl + (anthropic ? "/messages?beta=true" : "/responses");
      const headers = anthropic
        ? { "x-api-key": lease.apiKey }
        : { authorization: `Bearer ${lease.apiKey}` };
      const send = async (body: Wire) => {
        const response = await fetch(url, {
          method: "POST",
          headers: new Headers(headers as Record<string, string>),
          body: JSON.stringify(body),
        });
        const raw = await response.text();
        expect(response.status, raw).toBe(200);
        return raw;
      };
      const schema = {
        type: "object",
        properties: { index: { type: "integer" } },
        required: ["index"],
      };
      const tools = anthropic
        ? [{ name: "lookup", input_schema: schema }]
        : [{ type: "function", name: "lookup", parameters: schema }];
      const start = { role: "user", content: "Find both." };
      const key = anthropic ? "messages" : "input";
      const first = JSON.parse(
        await send({ model: "untrusted-alias", tools, [key]: [start] }),
      );
      const calls: Wire[] = anthropic ? first.content : first.output;
      expect(
        calls.map((call) => [
          call.name,
          anthropic ? call.input : JSON.parse(call.arguments),
        ]),
      ).toEqual([
        ["lookup", { index: 0 }],
        ["lookup", { index: 1 }],
      ]);
      const history = anthropic
        ? [
            start,
            { role: "assistant", content: calls },
            {
              role: "user",
              content: calls.map((call, i) => ({
                type: "tool_result",
                tool_use_id: call.id,
                content: `result-${i}`,
              })),
            },
          ]
        : [
            start,
            ...calls,
            ...calls.map((call, i) => ({
              type: "function_call_output",
              call_id: call.call_id,
              output: `result-${i}`,
            })),
          ];
      const last = await send({
        model: "untrusted-alias",
        stream: true,
        tools,
        [key]: history,
      });
      expect(last).toContain("Both recorded results were read.");
      expect(last).toContain(
        anthropic ? "event: message_stop" : "event: response.completed",
      );
      expect(f.requests).toHaveLength(2);
      for (const request of f.requests) {
        expect(request.body.model).toBe("selected");
        expect(request.path).toBe(
          `/v1/${upstream === "openai-chat" ? "chat/completions" : upstream === "openai-responses" ? "responses" : "messages"}`,
        );
        expect(
          request.headers[
            upstream === "anthropic-messages" ? "x-api-key" : "authorization"
          ],
        ).toBe(
          upstream === "anthropic-messages"
            ? "upstream-only"
            : "Bearer upstream-only",
        );
      }
      const items: Wire[] =
        f.requests[1]!.body.messages ?? f.requests[1]!.body.input;
      const sentCalls =
        upstream === "openai-chat"
          ? items
              .flatMap((item) => item.tool_calls ?? [])
              .map((call) => call.id)
          : upstream === "openai-responses"
            ? items
                .filter((item) => item.type === "function_call")
                .map((item) => item.call_id)
            : items
                .flatMap((item) => item.content)
                .filter((b) => b?.type === "tool_use")
                .map((b) => b.id);
      const sentResults =
        upstream === "openai-chat"
          ? items
              .filter((item) => item.role === "tool")
              .map((item) => item.tool_call_id)
          : upstream === "openai-responses"
            ? items
                .filter((item) => item.type === "function_call_output")
                .map((item) => item.call_id)
            : items
                .flatMap((item) => item.content)
                .filter((b) => b?.type === "tool_result")
                .map((b) => b.tool_use_id);
      expect(new Set(sentCalls).size).toBe(2);
      expect(sentResults).toEqual(sentCalls);
      expect(JSON.stringify(items)).toContain("result-1");
    },
  );
  it("selects the same-origin native endpoint before conversion and binds its wire model", async () => {
    const f = await fixture("openai-chat", {});
    Object.assign(f.profile.modelConfigurations!, {
      selected: {
        protocolEndpoints: {
          "anthropic-messages": { baseUrl: f.baseUrl, model: "native-alias" },
        },
      },
    });
    const lease = await f.lease("anthropic-messages");
    expect(lease.model).toBe("native-alias");
    await (
      await fetch(lease.baseUrl + "/messages", {
        method: "POST",
        headers: {
          "x-api-key": lease.apiKey,
          "anthropic-beta": "test-feature",
        },
        body: JSON.stringify({ model: "ignored", messages: [], stream: true }),
      })
    ).text();
    expect(f.requests[0]).toMatchObject({
      path: "/v1/messages",
      headers: {
        "x-api-key": "upstream-only",
        "anthropic-beta": "test-feature",
      },
      body: { model: "native-alias" },
    });
  });
  it("rejects an unrepresentable hosted tool before contacting the upstream", async () => {
    const f = await fixture("openai-chat");
    const lease = await f.lease("openai-responses");
    const response = await fetch(lease.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${lease.apiKey}` },
      body: JSON.stringify({
        model: "selected",
        input: "search",
        tools: [{ type: "web_search" }],
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("web_search");
    expect(f.requests).toHaveLength(0);
  });
  it("revokes a native lease when the selected model connection is disabled", async () => {
    const fixtureConnection = await fixture("openai-chat");
    const lease = await fixtureConnection.lease("openai-responses");
    const revoked = new Promise<void>((resolve) => {
      lease.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    fixtureConnection.changeProfile({ enabled: false, updatedAt: "disabled" });
    await revoked;
    await lease.release();
    await expect(fetch(lease.baseUrl + "/responses")).rejects.toThrow();
    expect(fixtureConnection.requests).toHaveLength(0);
  });
  it.each([
    [400, "MODEL_CONNECTION_REQUEST"],
    [401, "MODEL_CONNECTION_AUTH"],
    [402, "MODEL_CONNECTION_BALANCE"],
    [404, "MODEL_CONNECTION_MODEL"],
    [429, "MODEL_CONNECTION_RATE_LIMIT"],
    [503, "MODEL_CONNECTION_UNAVAILABLE"],
  ])("preserves upstream HTTP %i with a safe error and one upstream request", async (status, code) => {
    const f = await fixture("openai-chat", undefined, () => JSON.stringify({
      error: { message: "provider diagnostic with private endpoint" },
    }), status);
    const lease = await f.lease("openai-responses");
    const response = await fetch(lease.baseUrl + "/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${lease.apiKey}` },
      body: JSON.stringify({ input: "1+1", stream: true }),
    });
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body.error).toMatchObject({ code, message: code });
    expect(JSON.stringify(body)).not.toContain("private endpoint");
    expect(f.requests).toHaveLength(1);
  });
});
