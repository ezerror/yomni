import type { DelegateDefinition, HistoryConversationCatalog, ScheduledContextInput, ScheduledContextManifest, ScheduledRunTarget } from "@modera/plugin-sdk";

export interface CanvasNode {
  id: string; kind: "question" | "note" | "material"; title: string; body: string; answer: string;
  position: { x: number; y: number }; collapsed: boolean; excluded: boolean;
  roleId: string; selection?: ScheduledRunTarget["selection"]; generatedHash?: string;
  answerTruncated?: boolean;
  origin?: { sessionId: string; messageIds: string[]; revision: string; missingAttachments?: string[] };
}
export interface CanvasEdge { id: string; source: string; target: string; kind: "structure" | "reference"; depth: "node" | "full"; order: number; excluded: boolean }
export interface CanvasGraph { nodes: CanvasNode[]; edges: CanvasEdge[] }
export interface CanvasExecution {
  id: string; nodeId: string; graphHash: string; input: ScheduledContextInput; prompt: string;
  roleId: string; roleName: string; target?: ScheduledRunTarget; runId?: string;
  state: "starting" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  text: string; error?: string; waitingForInput?: boolean; truncated?: boolean;
  context?: ScheduledContextManifest; sequence?: number; tools: { id: string; name: string; title: string }[];
  startedAt: number; finishedAt?: number;
}
export interface CanvasDocument extends CanvasGraph {
  id: string; projectId: string; title: string; revision: number; updatedAt: number;
  roleId: string; selection?: ScheduledRunTarget["selection"];
  undo: CanvasGraph[]; redo: CanvasGraph[]; runs: CanvasExecution[];
}
export interface NativeLayout { projectId: string; sessionId: string; positions: { id: string; x: number; y: number }[] }
export interface ProjectMap { projectId: string; sessionIds: string[]; positions: { id: string; x: number; y: number }[]; collapsedNodeIds?: string[] }
export interface NativeReference { source: string; target: string; depth: "node" | "full"; excluded: boolean }
/** Graph metadata only. Input, attachments and model controls stay in the host Composer. */
export interface NativeDraftMention { source: string; providerId: string; resourceId: string; revision: string; introduced: boolean }
export interface NativeDraftNode { id: string; x: number; y: number; revision: number; sources: Omit<NativeReference, "target">[]; mentions?: NativeDraftMention[] }
export interface NativeDisplayState { positions: ProjectMap["positions"]; collapsedNodeIds: string[]; references?: NativeReference[] }
export type NativeMaterialSummary = { state: "queued" | "claimed" } | { state: "started"; sessionId: string; messageId: string } | { state: "attention"; error: string; source?: NativeMaterialSource };
export interface NativeMaterial { attachmentId: string; x: number; y: number; summary?: NativeMaterialSummary }
export interface NativeMaterialSource { attachmentId: string; sessionId: string; messageId: string; revision: string }
export interface NativeRoleStartup { id: string; roleId: string; roleName: string; state: "preparing" | "prepared" | "started" | "attention"; createdAt: number; target?: ScheduledRunTarget; runId?: string; messageId?: string; error?: string }
export interface NativeCanvas extends ProjectMap { id: string; title: string; createdAt: number; updatedAt: number; archived: boolean; drafts?: NativeDraftNode[]; contextCaptures?: import("./native-context-capture").NativeContextCapture[]; draftReceipts?: { draftId: string; sessionId: string; messageId: string; sources: NativeDraftNode["sources"]; context?: import("./native-context-capture").NativeContextCapture }[]; cancelledDraftIds?: string[]; autoSummarize?: boolean; materials?: NativeMaterial[]; materialSources?: NativeMaterialSource[]; undoDisplay?: NativeDisplayState[]; redoDisplay?: NativeDisplayState[]; viewport?: { x: number; y: number; zoom: number }; references?: NativeReference[]; pendingContinuation?: { source: string; x: number; y: number; knownNodeIds: string[] } }
export interface NativeNodeSummary { projectId: string; sessionId: string; messageId: string; revision: string; summary: import("./native-node-summary").NodeSummary }
export interface CanvasState { version: 1; documents: CanvasDocument[]; nodeSummaries?: NativeNodeSummary[]; nativeLayouts?: NativeLayout[]; projectMaps?: ProjectMap[]; nativeCanvases?: NativeCanvas[]; activeCanvases?: { projectId: string; canvasId: string }[]; roleStartups?: { canvasId: string; projectId: string; startup: NativeRoleStartup }[] }
export interface CanvasPreview { prompt: string; context: ScheduledContextInput; hash: string; estimatedTokens: number; warnings: string[] }
export interface CanvasExecutionView extends Omit<CanvasExecution, "input" | "prompt"> {}
export interface CanvasDocumentView extends Omit<CanvasDocument, "undo" | "redo" | "runs"> {
  undoDepth: number; redoDepth: number; runs: CanvasExecutionView[];
}
export interface CanvasData {
  projectId: string; canvases: { id: string; title: string }[]; documents: CanvasDocumentView[];
  focusedNode?: CanvasNode; exportPart?: { canvasId: string; revision: number; offset: number; text: string; nextOffset: number | null };
  roles: (Pick<DelegateDefinition, "id" | "name" | "selection"> & { enabled: boolean })[];
  models: { profileId: string; name: string; models: readonly string[]; efforts?: Readonly<Record<string, readonly ScheduledRunTarget["selection"]["reasoningEffort"][]>> }[];
  previews: Record<string, CanvasPreview>; staleNodeIds: string[]; executionAvailable: boolean;
  history?: HistoryConversationCatalog; error?: string;
}
