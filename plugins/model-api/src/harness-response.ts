import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { ServerResponse } from "node:http";
import {
  ModelLimitError,
  type ModelInferenceOutputEvent,
  type ModelInferenceUsage,
} from "@yomni/contracts/model-inference";
import type { HarnessProtocol, ToolIdentity } from "./harness-request";
import { clientCallId } from "./harness-replay";

type Item = Record<string, unknown>;
const opaque = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

/** Project a single model turn. A tool is published only after the provider has committed its complete arguments. */
export async function sendHarnessResponse(
  response: ServerResponse,
  protocol: HarnessProtocol,
  model: string,
  streaming: boolean,
  identities: ReadonlyMap<string, ToolIdentity>,
  events: AsyncIterable<ModelInferenceOutputEvent>,
  signal: AbortSignal,
) {
  const anthropic = protocol === "anthropic-messages";
  const id = opaque(anthropic ? "msg" : "resp");
  const created = Math.floor(Date.now() / 1000);
  const output: Item[] = [];
  let sequence = 0,
    begun = false,
    hasCalls = false,
    text = "";
  let activeText: { id: string; index: number } | undefined;
  let usage: ModelInferenceUsage = { inputTokens: 0, outputTokens: 0 };
  async function send(type: string, data: Item) {
    if (!streaming) return;
    if (!response.headersSent)
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
    const payload = {
      type,
      ...data,
      ...(anthropic ? {} : { sequence_number: sequence++ }),
    };
    if (!response.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`))
      await once(response, "drain", { signal });
  }
  function envelope(state: "in_progress" | "completed" | "incomplete") {
    const tokens = {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
    };
    if (anthropic)
      return {
        id,
        model,
        type: "message",
        role: "assistant",
        content: output,
        stop_reason:
          state === "in_progress"
            ? null
            : state === "incomplete"
              ? "max_tokens"
              : hasCalls
                ? "tool_use"
                : "end_turn",
        stop_sequence: null,
        usage: tokens,
      };
    return {
      id,
      model,
      object: "response",
      created_at: created,
      output,
      status: state,
      incomplete_details:
        state === "incomplete" ? { reason: "max_output_tokens" } : null,
      error: null,
      usage: {
        ...tokens,
        total_tokens: usage.inputTokens + usage.outputTokens,
        input_tokens_details: { cached_tokens: usage.cacheReadTokens ?? 0 },
        output_tokens_details: { reasoning_tokens: usage.reasoningTokens ?? 0 },
      },
    };
  }
  async function start() {
    if (begun) return;
    begun = true;
    const value = envelope("in_progress");
    if (anthropic) await send("message_start", { message: value });
    else {
      await send("response.created", { response: value });
      await send("response.in_progress", { response: value });
    }
  }
  async function appendText(delta: string) {
    if (!activeText) {
      activeText = { id: opaque("msg"), index: output.length };
      if (anthropic) {
        await send("content_block_start", {
          index: activeText.index,
          content_block: { type: "text", text: "" },
        });
      } else {
        await send("response.output_item.added", {
          output_index: activeText.index,
          item: {
            id: activeText.id,
            type: "message",
            role: "assistant",
            status: "in_progress",
            content: [],
          },
        });
        await send("response.content_part.added", {
          item_id: activeText.id,
          output_index: activeText.index,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        });
      }
    }
    text += delta;
    if (anthropic)
      await send("content_block_delta", {
        index: activeText.index,
        delta: { type: "text_delta", text: delta },
      });
    else
      await send("response.output_text.delta", {
        item_id: activeText.id,
        output_index: activeText.index,
        content_index: 0,
        delta,
        logprobs: [],
      });
  }
  async function closeText() {
    if (!activeText) return;
    const { id, index } = activeText;
    if (anthropic) {
      output.push({ type: "text", text });
      await send("content_block_stop", { index });
    } else {
      const part = { type: "output_text", text, annotations: [], logprobs: [] };
      const item = {
        id,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [part],
      };
      output.push(item);
      const pos = { item_id: id, output_index: index, content_index: 0 };
      await send("response.output_text.done", { ...pos, text, logprobs: [] });
      await send("response.content_part.done", { ...pos, part });
      await send("response.output_item.done", { output_index: index, item });
    }
    activeText = undefined;
    text = "";
  }
  async function appendCall(
    event: Extract<ModelInferenceOutputEvent, { type: "tool-call" }>,
  ) {
    const identity = identities.get(event.name);
    if (!identity) throw new Error("The model returned an unknown tool");
    const index = output.length;
    const callId = clientCallId(event.id);
    const args = JSON.stringify(event.input);
    hasCalls = true;
    if (anthropic) {
      const tool = { type: "tool_use", id: callId, name: identity.name };
      output.push({ ...tool, input: event.input });
      await send("content_block_start", {
        index,
        content_block: { ...tool, input: {} },
      });
      await send("content_block_delta", {
        index,
        delta: { type: "input_json_delta", partial_json: args },
      });
      await send("content_block_stop", { index });
      return;
    }
    const custom = identity.custom;
    if (identity.search) {
      const item = {
        type: "tool_search_call",
        id: opaque("tsc"),
        call_id: callId,
        execution: "client",
        status: "completed",
        arguments: event.input,
      };
      output.push(item);
      await send("response.output_item.added", {
        output_index: index,
        item: { ...item, status: "in_progress", arguments: {} },
      });
      await send("response.output_item.done", { output_index: index, item });
      return;
    }
    const data = custom ? event.input.input : args;
    if (typeof data !== "string")
      throw new Error("The model returned invalid custom tool input");
    const itemId = opaque(custom ? "ctc" : "fc");
    const key = custom ? "input" : "arguments";
    const eventPrefix = custom
      ? "response.custom_tool_call_input"
      : "response.function_call_arguments";
    const base = {
      id: itemId,
      type: custom ? "custom_tool_call" : "function_call",
      call_id: callId,
      name: identity.name,
      ...(identity.namespace ? { namespace: identity.namespace } : {}),
    };
    const item = { ...base, [key]: data, status: "completed" };
    output.push(item);
    await send("response.output_item.added", {
      output_index: index,
      item: { ...base, [key]: "", status: "in_progress" },
    });
    await send(`${eventPrefix}.delta`, {
      item_id: itemId,
      output_index: index,
      delta: data,
    });
    await send(`${eventPrefix}.done`, {
      item_id: itemId,
      output_index: index,
      name: identity.name,
      [key]: data,
    });
    await send("response.output_item.done", { output_index: index, item });
  }
  let incomplete = false;
  try {
    for await (const event of events) {
      await start();
      if (event.type === "text-delta") await appendText(event.text);
      if (event.type === "tool-call") {
        await closeText();
        await appendCall(event);
      }
      if (event.type === "completed" && event.usage) usage = event.usage;
    }
  } catch (error) {
    if (error instanceof ModelLimitError && error.kind === "output") {
      incomplete = true;
      if (error.recovery?.usage) usage = error.recovery.usage;
    } else {
      if (!response.headersSent || signal.aborted) throw error;
      const failure = {
        type: "api_error",
        code: "upstream_error",
        message: "The upstream model stream was interrupted.",
      };
      await send(
        "error",
        anthropic
          ? { error: failure }
          : { code: failure.code, message: failure.message, param: null },
      );
      response.end();
      return;
    }
  }
  await start();
  await closeText();
  const result = envelope(incomplete ? "incomplete" : "completed");
  if (!streaming) {
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(result));
    return;
  }
  if (anthropic) {
    await send("message_delta", {
      delta: { stop_reason: result.stop_reason, stop_sequence: null },
      usage: result.usage,
    });
    await send("message_stop", {});
  } else
    await send(incomplete ? "response.incomplete" : "response.completed", {
      response: result,
    });
  response.end();
}
