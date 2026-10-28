import type { KnowledgeDocument } from "./store.ts";
import type { KnowledgeMatch } from "./search.ts";
import type { KnowledgeFolder } from "./folders.ts";
import type { LibraryArea } from "./libraries.ts";

export interface LibrarySummary {
  id: string;
  name: string;
  area: LibraryArea;
  count: number;
  folders: KnowledgeFolder[];
  folderCounts: Record<string, number>;
}
export interface DocumentSummary {
  id: string;
  title: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  folderId?: string;
  size: number;
  source: string;
  type: string;
}
export interface WorkbenchView {
  area: LibraryArea;
  libraryId: string;
  folderId: string;
  libraries: LibrarySummary[];
  documents: DocumentSummary[];
  folders: KnowledgeFolder[];
  selected?: KnowledgeDocument;
  query: string;
  matches: KnowledgeMatch[];
  maxDocumentChars: number;
  vector: {
    model: string;
    status: "disabled" | "pending" | "indexing" | "ready" | "failed";
    error?: string | undefined;
    models: readonly { id: string; label: string; provider: string }[];
    documentStatus: Record<
      string,
      "disabled" | "pending" | "indexing" | "ready" | "failed"
    >;
  };
  transfer?: {
    token?: string;
    id?: string;
    offset?: number;
    data?: string;
    done?: boolean;
  };
  assetTransfer?:
    | {
        id: string;
        name?: string;
        mime?: string;
        size?: number;
        offset?: number;
        data?: string;
        done?: boolean;
      }
    | undefined;
  ocr?: {
    token: string;
    status: "running" | "ready" | "failed";
    result?: { content: string; sections: { label: string; line: number }[] };
  };
}
