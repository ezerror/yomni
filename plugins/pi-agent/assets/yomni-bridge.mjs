import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
} from "@earendil-works/pi-ai";

export default async function (pi) {
  const config = JSON.parse(process.env.YOMNI_PI_BRIDGE);
  delete process.env.YOMNI_PI_BRIDGE;
  const modelId = config.modelId ?? "selected";
  const headers = {
    authorization: `Bearer ${config.token}`,
    "content-type": "application/json",
  };
  const call = async (path, input, signal) => {
    const response = await fetch(config.endpoint + path, {
      method: "POST",
      headers,
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok)
      throw new Error(
        (await response.json()).error ?? "Yomni operation failed",
      );
    return response.json();
  };
  const zeroUsage = () => ({
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  });
  let compacting = false;
  pi.on("session_before_compact", () => {
    compacting = true;
  });
  pi.on("session_compact", () => {
    compacting = false;
  });
  pi.on("session_compact_failed", () => {
    compacting = false;
  });
  pi.registerProvider("yomni", {
    name: "Yomni",
    baseUrl: config.endpoint,
    apiKey: "host-managed",
    api: "yomni",
    models: [
      {
        id: modelId,
        name: config.modelName ?? "Selected Yomni model",
        reasoning: !config.nativeTerminal,
        input: config.supportsImages === false ? ["text"] : ["text", "image"],
        contextWindow: config.inputBudget,
        maxTokens: Math.min(config.maxOutputTokens ?? 8192, config.inputBudget),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    streamSimple(model, context, options = {}) {
      const stream = createAssistantMessageEventStream();
      void (async () => {
        let partial = {
          role: "assistant",
          content: [],
          api: "yomni",
          provider: "yomni",
          model: modelId,
          usage: zeroUsage(),
          stopReason: "pending",
          timestamp: Date.now(),
        };
        try {
          const original = {
            messages: context.messages,
            systemPrompt: getCurrentSystemPrompt(context.messages),
            tools: getCurrentTools(context.messages),
            maxOutputTokens: options.maxTokens,
            purpose: compacting ? "compaction" : "chat",
          };
          const payload = {
            ...((await options.onPayload?.(original, model)) ?? original),
            purpose: original.purpose,
          };
          const response = await fetch(config.endpoint + "/model", {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
            signal: options.signal,
          });
          await options.onResponse?.(
            { status: response.status, headers: response.headers },
            model,
          );
          if (!response.ok)
            throw new Error(
              (await response.json()).error ?? "Yomni model request failed",
            );
          let buffer = "";
          for await (const part of response.body.pipeThrough(
            new TextDecoderStream(),
          )) {
            buffer += part;
            let boundary;
            while ((boundary = buffer.indexOf("\n")) >= 0) {
              const line = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 1);
              if (!line) continue;
              const event = JSON.parse(line);
              await options.onProviderStreamEvent?.(event, model);
              partial =
                event.partial ?? event.message ?? event.error ?? partial;
              stream.push(event);
            }
          }
          if (
            !["stop", "toolUse", "length", "error", "aborted"].includes(
              partial.stopReason,
            )
          )
            throw new Error(
              "The model stream was interrupted. Retry to continue.",
            );
        } catch (error) {
          partial = {
            ...partial,
            stopReason: options.signal?.aborted ? "aborted" : "error",
            errorMessage:
              error instanceof Error
                ? error.message
                : "Yomni model request failed",
          };
          stream.push({
            type: "error",
            reason: partial.stopReason,
            error: partial,
          });
        }
      })();
      return stream;
    },
  });
  const exported = new Set(config.tools.map((tool) => tool.id));
  for (const tool of config.tools)
    pi.registerTool({
      name: tool.id,
      label: tool.title,
      description: tool.description,
      parameters: tool.inputSchema,
      executionMode:
        tool.concurrency === "independent-read" ? "parallel" : "sequential",
      async execute(id, input, signal, onUpdate) {
        const result = await call(
          "/tool",
          { id, name: tool.id, input },
          signal,
        );
        return {
          content: [
            { type: "text", text: result.content },
            ...(result.images ?? []).map((image) => ({
              type: "image",
              ...image,
            })),
          ],
          details: result.details,
        };
      },
    });
  // Interactive Pi owns its native tools and UI. The chat harness uses Yomni's approvals.
  if (config.nativeTerminal) return;
  pi.on("tool_call", async (event) => {
    if (exported.has(event.toolName)) return;
    if (!config.externalToolsAllowed)
      return {
        block: true,
        reason: "This run only allows its Yomni tool policy.",
      };
    const result = await call("/approve", {
      id: event.toolCallId,
      name: event.toolName,
      input: event.input,
    });
    if (!result.allow)
      return { block: true, reason: "The user did not allow this tool call." };
  });
  if (!config.externalToolsAllowed) {
    const restrict = () => pi.setActiveTools([...exported]);
    pi.on("session_start", restrict);
    pi.on("before_agent_start", restrict);
  }
}
