import type { ConversationFindMatch, FindDocument } from "./conversation-find-documents";
import { ConversationFindIndex } from "./conversation-find-index";

export interface ConversationFindRequest {
  id: number;
  query: string;
  documents?: FindDocument[];
}

export type ConversationFindResponse =
  | { id: number; matches: ConversationFindMatch[] }
  | { id: number; error: true };

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<ConversationFindRequest>) => void;
  postMessage: (response: ConversationFindResponse) => void;
};
const index = new ConversationFindIndex();
let documents: FindDocument[] = [];
scope.onmessage = ({ data }) => {
  try {
    documents = data.documents ?? documents;
    scope.postMessage({ id: data.id, matches: index.find(documents, data.query) });
  } catch {
    scope.postMessage({ id: data.id, error: true });
  }
};
