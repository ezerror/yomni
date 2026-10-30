import type { ModelSelection } from "@anypal/contracts";
import type { AssistantMemoryOperation } from "../shared/types";
import type { AssistantMemoryWorkspaceLabels } from "./assistant-memory-labels.js";
export type Row = Record<string, unknown>;
export interface AssistantMemoryClient {
  openConversation?(id: string): Promise<void>;
  deleteConversation?(id: string, forget: boolean): Promise<void>;
  request<T = unknown>(
    operation: AssistantMemoryOperation,
    input?: Readonly<Record<string, unknown>>,
  ): Promise<T>;
  subscribe?(listener: () => void): () => void;
}
export interface AssistantMemoryWorkspaceProps {
  api: AssistantMemoryClient;
  labels?: Partial<AssistantMemoryWorkspaceLabels>;
  enabled?: boolean;
  onEnabledChange?: (enabled: boolean) => Promise<void>;
  models?: readonly { label: string; selection: ModelSelection }[];
}
export type Tab =
  | "overview"
  | "profile"
  | "library"
  | "strong"
  | "userFile"
  | "episodes"
  | "candidates"
  | "journal"
  | "conversations"
  | "settings";
