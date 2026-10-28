export type IndexStatus =
  | "disabled"
  | "pending"
  | "indexing"
  | "ready"
  | "failed"
  | "empty";

export interface DocumentIndexProgress {
  status: IndexStatus;
  chunkCount: number;
  completedChunks: number;
  totalChunks: number;
  stage?: "embedding" | "persisting";
  error?: string;
}

export interface VectorSnapshot {
  model: string;
  modelAvailable: boolean;
  status: IndexStatus;
  error?: string | undefined;
  models: readonly { id: string; label: string; provider: string }[];
  documentStatus: Record<string, IndexStatus>;
  documents: Record<string, DocumentIndexProgress>;
  summary: {
    total: number;
    counts: Record<IndexStatus, number>;
    completedChunks: number;
    totalChunks: number;
    chunkCount: number;
    activeDocument?: string | undefined;
  };
}
