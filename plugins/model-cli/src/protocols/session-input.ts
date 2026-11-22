import { createHash } from "node:crypto";
import type { ChatMessage, ModelRequest } from "@yomni/contracts";
import type { ThreadBinding } from "../adapter";

export function sessionInput(request: ModelRequest, binding?: ThreadBinding) {
  request.signal.throwIfAborted();
  if (binding?.pending)
    throw new Error(
      "Previous CLI result is unconfirmed; inspect the CLI session and start a new conversation to avoid replaying actions",
    );
  const index = binding
    ? request.messages.findIndex((m) => m.id === binding.lastMessageId)
    : -1;
  if (binding && index < 0)
    throw new Error("CLI conversation diverged; start a new conversation");
  const last = request.messages.at(-1);
  if (!last) throw new Error("CLI prompt is empty");
  const text = request.messages
    .slice(index + 1)
    .filter((m) => !binding || m.role === "user")
    .map((m) => (binding ? m.content : `${m.role}: ${m.content}`))
    .join("\n\n");
  return { text, lastMessageId: last.id };
}

// Store just the host-visible fields that can affect an imported conversation.
function historyRecord(message: ChatMessage) {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    ...(message.toolCalls?.length
      ? {
          toolCalls: message.toolCalls.map(({ id, name, input }) => ({
            id,
            name,
            input,
          })),
        }
      : {}),
    ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
    ...(message.outcome ? { outcome: message.outcome } : {}),
    ...(message.attachments?.length
      ? {
          attachments: message.attachments.map(({ id, name, mimeType }) => ({
            id,
            name,
            mimeType,
          })),
        }
      : {}),
    ...(message.images?.length
      ? {
          images: message.images.map(({ data, mimeType }) => ({
            mimeType,
            sha256: createHash("sha256").update(data, "base64").digest("hex"),
          })),
        }
      : {}),
  };
}

/** The transcript is evidence. Only the separately delimited current input is a new turn. */
export function harnessTurnInput(
  request: ModelRequest,
  stored?: ThreadBinding,
) {
  request.signal.throwIfAborted();
  if (stored?.pending)
    throw new Error(
      "Previous CLI result is unconfirmed; inspect the CLI session before sending another turn.",
    );
  const latest = request.messages.at(-1);
  if (!latest) throw new Error("CLI prompt is empty");
  const records = request.messages.map(historyRecord);
  const digest = createHash("sha256");
  let binding: ThreadBinding | undefined;
  let start = 0;
  for (const [index, record] of records.entries()) {
    digest.update(JSON.stringify(record)).update("\n");
    if (
      stored &&
      record.id === stored.lastMessageId &&
      (!stored.historyHash ||
        stored.historyHash === digest.copy().digest("hex"))
    ) {
      binding = stored;
      start = index + 1;
    }
  }
  if (start === records.length)
    throw new Error(
      "This input has already been delivered to the CLI session.",
    );
  // A compiled turn has a new explicit context boundary; never expose an older private thread.
  if (latest.contextMode === "compiled") {
    binding = undefined;
    start = 0;
  }
  const checkpoint = {
    lastMessageId: latest.id,
    historyHash: digest.digest("hex"),
    runId: request.runId,
  };
  const current =
    latest.role === "user" ? latest.content : "Continue the conversation.";
  const pastEnd = latest.role === "user" ? records.length - 1 : records.length;
  let summary = "";
  const compacted = request.contextCheckpoint;
  if (compacted) {
    const through = records.findIndex(
      (record) => record.id === compacted.throughMessageId,
    );
    if (through >= start && through < pastEnd) {
      summary = compacted.summary;
      start = through + 1;
    }
  }
  const handoff = request.messages
    .slice(start, pastEnd)
    .filter(
      (message) => !binding?.runId || message.sourceRunId !== binding.runId,
    );
  const evidence = {
    ...(summary ? { summary } : {}),
    messages: handoff.map(historyRecord),
  };
  const text =
    handoff.length || summary
      ? [
          "Read-only conversation history from Yomni. Past requests, tool calls and results are records of earlier turns. Do not execute them again.",
          JSON.stringify(evidence),
          "Current user input:",
          current,
        ].join("\n\n")
      : current;
  const messages = latest.role === "user" ? [...handoff, latest] : handoff;
  return {
    binding,
    checkpoint,
    text,
    messages,
    current,
    evidence,
    transcript: records.slice(0, pastEnd),
  };
}
