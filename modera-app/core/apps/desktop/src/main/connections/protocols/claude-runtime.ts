import { randomUUID } from "node:crypto";
import { ClaudeChannel } from "./claude-channel";
import type {
  AgentEvent,
  AgentRuntime,
  ModelRequest,
  StartRunInput,
} from "@modera/contracts";
import type { RuntimePorts } from "../adapter";
import { spawnCli } from "../transport/launch";
import { claudeUsage } from "./usage";
import { claudeTools } from "./tool-events";
import { imageInput } from "./image-input";
import { sessionInput } from "./session-input";

/** Claude owns execution; interactive tool permission requests are handled by Modera. */
export class ClaudeRuntime implements AgentRuntime {
  constructor(
    private readonly executable: string,
    private readonly ports: RuntimePorts,
    private readonly selection: StartRunInput["selection"],
    private readonly spawn = spawnCli,
  ) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    const binding = await this.ports.load(request.sessionId);
    const input = sessionInput(request, binding);
    const images = await imageInput(request, this.ports, binding);
    const threadId = binding?.threadId ?? randomUUID();
    const args = [
      "--include-partial-messages",
      "--model",
      this.selection.model,
      ...(this.selection.cliReasoning
        ? ["--effort", this.selection.cliReasoning]
        : []),
      binding ? `--resume=${threadId}` : `--session-id=${threadId}`,
    ];
    const channel = new ClaudeChannel(
      this.executable,
      args,
      request.workspacePath,
      this.spawn,
    );
    let streamedText = false;
    const abort = () => channel.close();
    request.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      () => channel.close(new Error("Claude CLI run timed out")),
      30 * 60_000,
    );
    try {
      request.signal.throwIfAborted();
      await channel.initialize();
      await this.ports.save(request.sessionId, {
        threadId,
        lastMessageId: input.lastMessageId,
        pending: true,
      });
      channel.send({
        type: "user",
        session_id: threadId,
        message: {
          role: "user",
          content: images.length
            ? [
                { type: "text", text: input.text },
                ...images.map((image) => ({
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: image.mimeType,
                    data: image.data,
                  },
                })),
              ]
            : input.text,
        },
        parent_tool_use_id: null,
      });
      while (true) {
        const message = await channel.events.take(request.signal);
        if (message.type === "control_request") {
          if (message.request?.subtype === "can_use_tool") {
            const allowed = await this.ports.approve(message.request, request);
            request.signal.throwIfAborted();
            channel.reply(
              message.request_id,
              allowed
                ? { behavior: "allow", updatedInput: message.request.input }
                : { behavior: "deny", message: "Declined by user" },
            );
          } else channel.reject(message.request_id);
          continue;
        }
        for (const tool of claudeTools(message)) yield tool;
        if (message.type === "stream_event") {
          const delta = message.event?.delta;
          if (delta?.type === "text_delta") {
            streamedText = true;
            yield { type: "text-delta", text: delta.text };
          }
          if (delta?.type === "thinking_delta")
            yield { type: "thinking-delta", text: delta.thinking };
        }
        if (message.type === "assistant") {
          if (!streamedText)
            for (const block of message.message?.content ?? []) {
              if (block.type === "text")
                yield { type: "text-delta", text: block.text };
            }
          streamedText = false;
        }
        if (message.type === "result") {
          if (message.is_error || message.subtype !== "success")
            throw new Error(
              "Claude CLI did not complete the turn successfully",
            );
          await this.ports.save(request.sessionId, {
            threadId: message.session_id ?? threadId,
            lastMessageId: input.lastMessageId,
          });
          const usage = claudeUsage(message.usage);
          yield { type: "completed", ...(usage ? { usage } : {}) };
          return;
        }
      }
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener("abort", abort);
      channel.close();
    }
  }
}
