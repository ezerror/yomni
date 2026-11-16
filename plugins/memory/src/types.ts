export interface MemoryConfig {
  /** Existing external banks keep their provider-owned locator across the brand migration. */
  bankPrefix?: "yomni" | "pal";
  mode: "local" | "remote";
  url: string;
  port: number;
  provider: string;
  modelId: string;
  model: string;
  modelUrl: string;
  automatic: boolean;
  configured: boolean;
}
export const defaultConfig: MemoryConfig = {
  bankPrefix: "yomni",
  mode: "local",
  url: "http://127.0.0.1:9077",
  port: 9077,
  provider: "yomni",
  modelId: "",
  model: "qwen3-coder:30b",
  modelUrl: "http://127.0.0.1:11434/v1",
  automatic: true,
  configured: false,
};
export interface Source {
  id: string;
  project: string;
  session: string;
  label: string;
  timestamp: string;
  text: string;
  truncated: boolean;
  operation: string;
  state: "pending" | "submitted" | "done" | "deleting" | "deleted";
  attempts: number;
  nextAttempt: number;
}
export interface MemoryRow {
  id: string;
  text: string;
  document: string;
  date: string;
  type: string;
  entities: string[];
}
export interface MemoryView {
  config: MemoryConfig;
  models: readonly { id: string; label: string; provider: string }[];
  hasKey: boolean;
  status: string;
  notice: string;
  pending: number;
  rows: MemoryRow[];
  total: number;
  query: string;
  offset: number;
  source?: { text: string; label: string; truncated: boolean };
}
