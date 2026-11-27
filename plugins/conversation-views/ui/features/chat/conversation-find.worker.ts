import {
  ConversationFindSession,
  type ConversationFindCommand,
  type ConversationFindSelection,
} from "./conversation-find-session";

type ConversationFindRequest = ConversationFindCommand & { id: number };

export type ConversationFindResponse =
  | ({ id: number } & ConversationFindSelection)
  | { id: number; error: true };

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<ConversationFindRequest>) => void;
  postMessage: (response: ConversationFindResponse) => void;
};
const session = new ConversationFindSession();
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage({ id: data.id, ...session.apply(data) });
  } catch {
    scope.postMessage({ id: data.id, error: true });
  }
};
