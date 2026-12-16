import type { ChatMessage, ToolCall, ToolDefinition } from "@yomni/contracts";
import type { AgentFileChangeData } from "@yomni/ui";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { groupTurns, projectConversationProcess } from "./processProjection";
import { sentSkillParts } from "./sent-skill-content";
import { isNativeCommandTool, nativeCommandDetails } from "./commandDisplay";
import { nativeFileChanges } from "./codex-file-changes";
import { indexToolResults, parsedResult, projectField, toolResult } from "./toolPresentation";
import { transcriptTextPattern } from "./conversation-find-text";

type FindPart = "reasoning" | "progress" | "command" | "directory" | "output" | "file-path" | "file-line";

export interface FindTextDocument {
  id: string;
  text: string;
  markdown: boolean;
  part?: FindPart;
  toolCallId?: string;
  fileIndex?: number;
  diffPage?: number;
  diffCell?: string;
}

export interface FindFileDocument {
  id: string;
  toolCallId: string;
  fileIndex: number;
  change: AgentFileChangeData;
}

export type FindDocument = FindTextDocument | FindFileDocument;

export interface FindDocumentPatch {
  start: number;
  deleteCount: number;
  insert: FindDocument[];
}

function sameFindDocument(previous: FindDocument, next: FindDocument): boolean {
  if (previous === next) return true;
  if (
    previous.id !== next.id ||
    previous.toolCallId !== next.toolCallId ||
    previous.fileIndex !== next.fileIndex
  )
    return false;
  if ("change" in previous) {
    if (!("change" in next)) return false;
    // Compare the inputs used by the worker to project file paths and diff rows.
    const before = previous.change;
    const after = next.change;
    return (
      before.path === after.path &&
      before.movePath === after.movePath &&
      before.before === after.before &&
      before.after === after.after &&
      before.patch === after.patch &&
      before.startLine === after.startLine
    );
  }
  return (
    !("change" in next) &&
    previous.text === next.text &&
    previous.markdown === next.markdown &&
    previous.part === next.part &&
    previous.diffPage === next.diffPage &&
    previous.diffCell === next.diffCell
  );
}

/** Keep the unchanged prefix and suffix in the worker, including completed tool output. */
export function conversationFindDocumentPatch(
  previous: readonly FindDocument[],
  next: readonly FindDocument[],
): FindDocumentPatch | undefined {
  const sharedLength = Math.min(previous.length, next.length);
  let start = 0;
  while (
    start < sharedLength &&
    sameFindDocument(previous[start]!, next[start]!)
  )
    start++;
  if (start === previous.length && start === next.length) return undefined;

  let suffix = 0;
  while (
    suffix < sharedLength - start &&
    sameFindDocument(
      previous[previous.length - suffix - 1]!,
      next[next.length - suffix - 1]!,
    )
  ) {
    suffix++;
  }
  return {
    start,
    deleteCount: previous.length - start - suffix,
    insert: next.slice(start, next.length - suffix),
  };
}

export interface ConversationFindMatch {
  messageId: string;
  occurrence: number;
  part?: FindPart;
  toolCallId?: string;
  fileIndex?: number;
  diffPage?: number;
  diffCell?: string;
}

function terminalFindParts(
  call: ToolCall,
  result: ChatMessage | undefined,
  terminal: boolean,
  liveOutput?: string,
): [FindPart, unknown][] {
  const details = nativeCommandDetails(call, result);
  if (details)
    return [
      ["directory", result?.outcome === "failed" ? undefined : details.cwd],
      ["command", details.command],
      ["output", details.output],
    ];
  if (!terminal) return [];
  if (!result) return [["output", liveOutput]];
  const value = parsedResult(result);
  return [["output", projectField(value, "output") ?? projectField(value, "stdout")]];
}

/** A global history hit can open the terminal card when the hit is in visible output. */
export function conversationSourceOutputCallId(
  messages: readonly ChatMessage[],
  messageId: string,
  matchText: string | undefined,
  tools: readonly ToolDefinition[],
): string | undefined {
  if (!matchText) return;
  const index = messages.findIndex((message) => message.id === messageId);
  const result = messages[index];
  if (result?.role !== "tool" || !result.toolCallId) return;

  for (let position = index - 1; position >= 0; position--) {
    const call = messages[position]?.toolCalls?.find(
      (call) => call.id === result.toolCallId,
    );
    if (!call) continue;
    const name = call.name.replace(/-/g, "_");
    const terminal = tools.some(
      (tool) => tool.id === name && tool.presentation?.kind === "terminal",
    );
    if (result.toolOutputLength !== undefined && (terminal || isNativeCommandTool(call.name)))
      return call.id;
    const output = terminalFindParts(call, result, terminal).find(
      ([part]) => part === "output",
    )?.[1];
    if (typeof output === "string" && transcriptTextPattern(matchText, "iu")?.test(output))
      return call.id;
    return;
  }
}

export function conversationFindDocuments(
  messages: readonly ChatMessage[],
  running: boolean,
  tools: readonly ToolDefinition[] = [],
  live?: {
    message: ChatMessage | undefined;
    results: ReadonlyMap<string, ChatMessage>;
    terminalOutputs?: ReadonlyMap<string, string>;
  },
): FindDocument[] {
  const turns = groupTurns(messages);
  const documents: FindDocument[] = [];
  const terminalTools = new Set(
    tools.filter((tool) => tool.presentation?.kind === "terminal").map((tool) => tool.id),
  );
  for (const [index, turn] of turns.entries()) {
    if (turn.user?.content) {
      documents.push({
        id: turn.user.id,
        text: sentSkillParts(displayMessageContent(turn.user))
          .map((part) => part.skill?.name ?? part.text)
          .join(""),
        markdown: false,
      });
    }
    const latest = index === turns.length - 1;
    const isRunning = running && latest;
    const liveMessage = isRunning && live?.message?.toolCalls?.length
      ? { ...live.message, content: "", thinking: "" }
      : undefined;
    const { items, final } = projectConversationProcess(turn.steps, isRunning, liveMessage);
    const results = indexToolResults(turn.steps);
    if (latest && live) {
      for (const [id, result] of live.results) results.set(id, result);
    }
    for (const item of items) {
      if (item.kind === "message") {
        const { id, thinking, content, delegationReport } = item.message;
        if (delegationReport) continue;
        const text = thinking || content;
        if (text)
          documents.push({
            id,
            text,
            markdown: true,
            part: thinking ? "reasoning" : "progress",
          });
        continue;
      }
      for (const call of item.calls) {
        const result = results.get(call.id);
        if (!result && !isRunning) continue;
        if (call.name === "cli.fileChange" || result?.toolFileChange) {
          const outcome = result && toolResult(result);
          if (outcome && (!outcome.failed || outcome.approvalDeclined)) {
            for (const [fileIndex, change] of nativeFileChanges(call, result).entries())
              documents.push({ id: turn.id, toolCallId: call.id, fileIndex, change });
          }
          continue;
        }
        const terminal = terminalTools.has(call.name.replace(/-/g, "_"));
        const liveOutput = isRunning ? live?.terminalOutputs?.get(call.id) : undefined;
        for (const [part, text] of terminalFindParts(call, result, terminal, liveOutput)) {
          if (typeof text === "string" && text)
            documents.push({
              id: turn.id,
              toolCallId: call.id,
              part,
              text,
              markdown: false,
            });
        }
      }
    }
    if (final?.content && !final.delegationReport)
      documents.push({ id: final.id, text: final.content, markdown: true });
  }
  return documents;
}
