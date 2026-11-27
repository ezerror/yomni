import type { ChatMessage } from "@yomni/contracts";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";
import { finalProcessAnswer, groupTurns } from "./processProjection";
import { sentSkillParts } from "./sent-skill-content";

export interface FindDocument {
  id: string;
  text: string;
  markdown: boolean;
}

export interface ConversationFindMatch {
  messageId: string;
  occurrence: number;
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
    const final = finalProcessAnswer(
      turn.steps.findLast((message) => message.role === "assistant"),
      running && index === turns.length - 1,
    );
    if (final?.content && !final.delegationReport)
      documents.push({ id: final.id, text: final.content, markdown: true });
  }
  return documents;
}
