import type { ChatMessage, ToolDefinition } from "@yomni/contracts";
import type { AgentFileChangeData } from "@yomni/ui";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { groupTurns, projectProcess } from "./processProjection";
import { sentSkillParts } from "./sent-skill-content";
import { nativeCommandDetails } from "./commandDisplay";
import { codexFileChanges } from "./codex-file-changes";
import { indexToolResults, parsedResult, projectField, toolResult } from "./toolPresentation";

type FindPart = "reasoning" | "progress" | "command" | "directory" | "output" | "file-path" | "file-line";

export interface FindTextDocument {
  id: string;
  text: string;
  markdown: boolean;
  part?: FindPart;
  toolCallId?: string;
  fileIndex?: number;
  diffCell?: string;
}

export interface FindFileDocument {
  id: string;
  toolCallId: string;
  fileIndex: number;
  change: AgentFileChangeData;
}

export type FindDocument = FindTextDocument | FindFileDocument;

export interface ConversationFindMatch {
  messageId: string;
  occurrence: number;
  part?: FindPart;
  toolCallId?: string;
  fileIndex?: number;
  diffCell?: string;
}

export function conversationFindDocuments(
  messages: readonly ChatMessage[],
  running: boolean,
  tools: readonly ToolDefinition[] = [],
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
    const isRunning = running && index === turns.length - 1;
    const { items, final } = projectProcess(turn.steps, isRunning);
    const results = indexToolResults(turn.steps);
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
        if (!result) continue;
        if (call.name === "cli.fileChange") {
          if (!toolResult(result).failed) {
            for (const [fileIndex, change] of codexFileChanges(call).entries())
              documents.push({ id: turn.id, toolCallId: call.id, fileIndex, change });
          }
          continue;
        }
        const details = nativeCommandDetails(call, result);
        const parts: [FindPart, unknown][] = [];
        if (details) {
          parts.push(
            ["directory", result.outcome === "failed" ? undefined : details.cwd],
            ["command", details.command],
            ["output", details.output],
          );
        } else if (terminalTools.has(call.name.replace(/-/g, "_"))) {
          const value = parsedResult(result);
          parts.push(["output", projectField(value, "output") ?? projectField(value, "stdout")]);
        }
        for (const [part, text] of parts) {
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
