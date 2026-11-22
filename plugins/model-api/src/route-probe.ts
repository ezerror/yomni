import { randomBytes } from "node:crypto";
import type {
  ModelInferenceMessage,
  ModelInferenceOutputEvent,
  ModelInferenceTool,
} from "@yomni/contracts/model-inference";
import type {
  ModelEndpointTestRequest,
  ModelEndpointTestResult,
} from "@yomni/contracts/model-endpoint";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import type {
  ApiBackgroundTransport,
  GatewayProfile,
} from "./background-transport";
import { createApiModelAdapter } from "./pi-api-adapter";

const tool: ModelInferenceTool = {
  id: "read_probe_value",
  description: "Return the synthetic value for this connection test.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/** Use the same gateway and client wire format as a run, with a synthetic read-only tool. */
export async function probeModelRoute(
  background: ApiBackgroundTransport,
  profile: GatewayProfile,
  model: string,
  route: NonNullable<ModelEndpointTestRequest["harnessRoute"]>,
  signal: AbortSignal,
): Promise<NonNullable<ModelEndpointTestResult["routeCheck"]>> {
  let lease: ModelWorkerTransportLease | undefined;
  let stage: "connection" | "tool-result" = "connection";
  try {
    if (route.protocol !== "model-adapter") {
      const endpoint =
        profile.modelConfigurations?.[model]?.protocolEndpoints?.[
          route.protocol
        ];
      if (
        endpoint &&
        new URL(endpoint.baseUrl).origin !== new URL(profile.baseUrl).origin
      )
        return "endpoint";
      lease = await background.openEndpoint(
        profile,
        { model, protocol: route.protocol },
        signal,
        signal,
      );
    }
    const wireModel = lease?.model ?? model;
    const adapter = await createApiModelAdapter({
      baseUrl: lease?.baseUrl ?? profile.baseUrl,
      model: wireModel,
      protocol:
        route.protocol === "model-adapter" ? profile.protocol : route.protocol,
      apiKey: lease?.apiKey ?? profile.apiKey,
      ...(!lease && profile.headers ? { headers: profile.headers } : {}),
      reasoningEffort: "default",
    });
    const base = {
      model: wireModel,
      profileId: profile.id,
      signal,
      tools: [tool],
      reasoningEffort: "default" as const,
      recovery: { request: async () => false },
    };
    const messages: ModelInferenceMessage[] = [
      {
        id: "instruction",
        createdAt: "",
        role: "user",
        content:
          "Call read_probe_value exactly once with {}. After receiving the tool result, reply with its exact value and nothing else.",
      },
    ];
    const calls: Extract<ModelInferenceOutputEvent, { type: "tool-call" }>[] =
      [];
    let content = "",
      thinking = "";
    let blocks: ModelInferenceMessage["modelBlocks"];
    for await (const event of adapter.stream({ ...base, messages })) {
      if (event.type === "text-delta") content += event.text;
      if (event.type === "thinking-delta") thinking += event.text;
      if (event.type === "model-blocks") blocks = event.blocks;
      if (event.type === "tool-call") calls.push(event);
    }
    const call = calls[0];
    if (
      calls.length !== 1 ||
      !call ||
      call.name !== tool.id ||
      Object.keys(call.input).length
    )
      return "tool-call";
    stage = "tool-result";
    const value = `probe-${randomBytes(8).toString("hex")}`;
    messages.push(
      {
        id: "call",
        role: "assistant",
        createdAt: "",
        content,
        toolCalls: [{ id: call.id, name: call.name, input: call.input }],
        ...(thinking ? { thinking } : {}),
        ...(blocks ? { modelBlocks: blocks } : {}),
      },
      {
        id: "result",
        role: "tool",
        createdAt: "",
        toolCallId: call.id,
        content: value,
      },
    );
    let reply = "";
    for await (const event of adapter.stream({ ...base, messages })) {
      if (event.type === "tool-call") return "tool-result";
      if (event.type === "text-delta") reply += event.text;
    }
    return reply.includes(value) ? "passed" : "tool-result";
  } catch {
    return stage;
  } finally {
    await lease?.release();
  }
}
