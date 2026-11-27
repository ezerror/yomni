import type { ChatMessage } from "@yomni/contracts";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { groupTurns, projectProcess } from "./processProjection";
import { sentSkillParts } from "./sent-skill-content";
import { codexCommandDetails } from "./commandDisplay";
import { indexToolResults, toolResult } from "./toolPresentation";

type FindPart = "progress" | "command" | "directory" | "output";

export interface FindDocument {
  id: string;
  text: string;
  markdown: boolean;
  part?: FindPart;
  toolCallId?: string;
}

export interface ConversationFindMatch {
  messageId: string;
  occurrence: number;
  part?: FindPart;
  toolCallId?: string;
}

export function conversationFindDocuments(
  messages: readonly ChatMessage[],
  running: boolean,
): FindDocument[] {
  const turns = groupTurns(messages);
  const documents: FindDocument[] = [];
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
        if (item.message.content && !item.message.delegationReport)
          documents.push({
            id: item.message.id,
            text: item.message.content,
            markdown: true,
            part: "progress",
          });
        continue;
      }
      for (const call of item.calls) {
        const result = results.get(call.id);
        if (!result) continue;
        const details = codexCommandDetails(call, result);
        if (!details) continue;
        const parts: [FindPart, string | undefined][] = [
          ["directory", toolResult(result).failed ? undefined : details.cwd],
          ["command", details.command],
          ["output", details.output],
        ];
        for (const [part, text] of parts) {
          if (text)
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
