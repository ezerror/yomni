import type {
  ConversationFindMatch,
  FindDocument,
  FindDocumentPatch,
} from "./conversation-find-documents";
import {
  ConversationFindIndex,
  type ConversationFindResults,
} from "./conversation-find-index";

export type ConversationFindCommand =
  | {
      query: string;
      documents?: FindDocument[];
      patch?: FindDocumentPatch;
      preserve: boolean;
    }
  | { direction: -1 | 1 };

export interface ConversationFindSelection {
  count: number;
  index: number;
  match?: ConversationFindMatch;
}

/** Keep the result set in the worker. The view receives only the current position. */
export class ConversationFindSession {
  private readonly index = new ConversationFindIndex();
  private documents: FindDocument[] = [];
  private results?: ConversationFindResults;
  private active = 0;
  private query = "";

  apply(command: ConversationFindCommand): ConversationFindSelection {
    if ("direction" in command) {
      const count = this.results?.count ?? 0;
      if (count)
        this.active = (this.active + command.direction + count) % count;
    } else {
      const previous =
        command.preserve && this.query === command.query
          ? this.results?.at(this.active)
          : undefined;
      const patch = command.patch;
      const documents =
        command.documents ??
        (patch
          ? [
              ...this.documents.slice(0, patch.start),
              ...patch.insert,
              ...this.documents.slice(patch.start + patch.deleteCount),
            ]
          : this.documents);
      if (
        !this.results ||
        documents !== this.documents ||
        this.query !== command.query
      ) {
        this.documents = documents;
        this.query = command.query;
        this.results = undefined;
        this.results = this.index.find(documents, command.query);
      }
      this.active = previous ? Math.max(0, this.results.indexOf(previous)) : 0;
    }
    const match = this.results?.at(this.active);
    return {
      count: this.results?.count ?? 0,
      index: this.active,
      ...(match ? { match } : {}),
    };
  }
}
