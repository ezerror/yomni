import { createHash } from "node:crypto";
import type { ChatMessage, ModelRequest } from "@yomni/contracts";
import { countTextTokens } from "@yomni/model-catalog/token-counter";
import type { ThreadBinding } from "../adapter";

// The workflow links an explicit replacement to the deleted turn. A missing
// checkpoint by itself is not evidence that the user requested an edit.
export function replacesLastInput(request: ModelRequest, stored: ThreadBinding) {
  const latest = request.messages.at(-1);
  return latest?.role === "user" && !latest.delegationReport &&
    Array.isArray(latest.previousLinkIds) && latest.previousLinkIds.includes(stored.lastMessageId) &&
    !request.messages.some(({ id }) => id === stored.lastMessageId);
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

interface HistoryEntry {
  message: ChatMessage;
  record: ReturnType<typeof historyRecord>;
}

function renderHandoff(
  entries: readonly HistoryEntry[],
  summary: string,
  current: string,
  omittedItems = 0,
) {
  const evidence = {
    ...(summary ? { summary } : {}),
    ...(omittedItems ? { omittedItems } : {}),
    messages: entries.map(({ record }) => record),
  };
  const text =
    entries.length || summary || omittedItems
      ? [
          "Read-only conversation history from Yomni. Past requests, tool calls and results are records of earlier turns. Do not execute them again.",
          JSON.stringify(evidence),
          "Current user input:",
          current,
        ].join("\n\n")
      : current;
  return { entries, evidence, text };
}

function attachmentAllowance(message?: ChatMessage): number {
  // The CLI encodes images itself. Other files contribute a path reference.
  const imageAllowance = 8_192;
  return (
    (message?.images?.length ?? 0) * imageAllowance +
    (message?.attachments ?? []).reduce(
      (total, file) =>
        total +
        (file.mimeType === "image/png" || file.mimeType === "image/jpeg"
          ? imageAllowance
          : 256 + countTextTokens(file.name)),
      0,
    )
  );
}

function budgetHandoff(
  entries: readonly HistoryEntry[],
  summary: string,
  current: string,
  latestUser: ChatMessage | undefined,
  inputBudget: number,
) {
  // Native tools, system context and resumed threads can already occupy the window.
  const allowance = Math.floor(inputBudget / 2) - attachmentAllowance(latestUser);
  const omittedTotal = entries.length + Number(!!summary);
  let remaining =
    allowance - countTextTokens(renderHandoff([], "", current, omittedTotal).text);
  if (remaining < 0) return renderHandoff([], "", current);

  const summaryCost = summary
    ? countTextTokens(JSON.stringify({ summary })) + 1
    : 0;
  let keptSummary = summaryCost <= remaining ? summary : "";
  if (keptSummary) remaining -= summaryCost;

  const selected = new Map<number, number>();
  const considered = new Set<number>();
  let attachments = 0;
  const add = (index: number) => {
    const entry = entries[index];
    if (!entry || considered.has(index)) return;
    considered.add(index);
    const reserve = attachmentAllowance(entry.message);
    if (reserve >= remaining) return;
    const cost = countTextTokens(JSON.stringify(entry.record) + ",") + reserve;
    if (cost > remaining) return;
    selected.set(index, reserve);
    attachments += reserve;
    remaining -= cost;
  };
  let firstUser = -1;
  let recentUser = -1;
  let recentReply = -1;
  for (const [index, { message }] of entries.entries()) {
    if (message.role === "user" && !message.delegationReport) {
      if (firstUser < 0) firstUser = index;
      recentUser = index;
    } else if (message.role === "assistant" && message.content) {
      recentReply = index;
    }
  }
  add(firstUser);
  add(recentUser);
  add(recentReply);
  for (let index = entries.length - 1; index >= 0 && remaining > 0; index--)
    add(index);

  // Verify the final serialized text, including its framing and omitted count.
  const render = () =>
    renderHandoff(
      entries.filter((_, index) => selected.has(index)),
      keptSummary,
      current,
      omittedTotal - selected.size - Number(!!keptSummary),
    );
  const priority = [...selected.keys()];
  let output = render();
  while (countTextTokens(output.text) + attachments > allowance) {
    const index = priority.pop();
    if (index !== undefined) {
      attachments -= selected.get(index)!;
      selected.delete(index);
    } else if (keptSummary) {
      keptSummary = "";
    } else {
      return renderHandoff([], "", current);
    }
    output = render();
  }
  return output;
}

/** The transcript is evidence. Only the separately delimited current input is a new turn. */
export function harnessTurnInput(
  request: ModelRequest,
  stored?: ThreadBinding,
  historyInputBudget?: number,
) {
  request.signal.throwIfAborted();
  if (stored?.pending)
    throw Object.assign(new Error(
      "Previous CLI result is unconfirmed; inspect the CLI session before sending another turn.",
    ), { code: "CLI_RESULT_UNCONFIRMED" });
  const latest = request.messages.at(-1);
  if (!latest) throw new Error("CLI prompt is empty");
  // Rebuilding context can change the history digest, but cannot make an
  // acknowledged input new. An explicit edit has its own message ID.
  if (stored && latest.id === stored.lastMessageId)
    throw new Error("This input has already been delivered to the CLI session.");
  const records = request.messages.map(historyRecord);
  const digest = createHash("sha256");
  let prefixHash = "";
  let binding: ThreadBinding | undefined;
  let start = 0;
  let receiptEnd = 0;
  for (const [index, record] of records.entries()) {
    if (index === records.length - 1) prefixHash = digest.copy().digest("hex");
    digest.update(JSON.stringify(record)).update("\n");
    if (stored && record.id === stored.lastMessageId) {
      if (receiptEnd)
        throw new Error("CLI history contains conflicting receipts. Reopen the chat before retrying.");
      receiptEnd = index + 1;
      if (!stored.historyHash || stored.historyHash === digest.copy().digest("hex")) {
        binding = stored;
        start = receiptEnd;
      }
    }
  }
  // A reply restored from the last acknowledged run is evidence, not a
  // request for the CLI to generate another continuation.
  const priorRun = stored?.runId;
  if (priorRun && latest.role === "assistant" &&
      request.messages.slice(receiptEnd).every(message => message.role !== "user" && message.sourceRunId === priorRun))
    throw new Error(
      "This input has already been delivered to the CLI session.",
    );
  // A compiled turn has a new explicit context boundary; never expose an older private thread.
  if (latest.contextMode === "compiled") {
    binding = undefined;
    start = 0;
  }
  if (stored?.requireSameThread && !binding)
    throw new Error(
      "The original CLI session history is unconfirmed. Reopen the original thread or start a new conversation.",
    );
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
    .map((message, index) => ({ message, record: records[start + index]! }))
    .filter(
      ({ message }) => !binding?.runId || message.sourceRunId !== binding.runId,
    );
  const latestUser = latest.role === "user" ? latest : undefined;
  const { entries, evidence, text } =
    historyInputBudget !== undefined && (handoff.length || summary)
      ? budgetHandoff(handoff, summary, current, latestUser, historyInputBudget)
      : renderHandoff(handoff, summary, current);
  const messages = entries.map(({ message }) => message);
  if (latestUser) messages.push(latestUser);
  return {
    binding,
    prefixHash,
    checkpoint,
    text,
    messages,
    current,
    evidence,
    transcript: records.slice(0, pastEnd),
  };
}
