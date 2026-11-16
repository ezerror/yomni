import type { PluginService } from "@yomni/plugin-sdk";
import type { ToolContext } from "@yomni/plugin-sdk/agent";
import type { FileChange } from "./write-transaction";

export interface AppliedFileChange {
  readonly type: "change";
  readonly projectId?: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly toolCallId?: string;
  readonly path: string;
  readonly before: string | null;
  readonly after: string;
}
export interface FileChangeBarrier {
  readonly type: "barrier";
  readonly runId: string;
  readonly token: string;
}
export interface PreviewFileChange {
  readonly type: "preview" | "preview-clear";
  readonly runId: string;
  readonly toolCallId: string;
  readonly path?: string;
  readonly added?: number;
  readonly removed?: number;
}
export type FileChangeEvent =
  | AppliedFileChange
  | FileChangeBarrier
  | PreviewFileChange;

type Listener = {
  projectId?: string;
  sessionId?: string;
  signal: AbortSignal;
  emit(value: FileChangeEvent): void;
};

/** The writer does no review work unless an active service consumer is listening. */
export class FileChangeEvents {
  constructor(
    private readonly hasSubscribers: (context: ToolContext) => boolean,
  ) {}
  private readonly listeners = new Set<Listener>();

  readonly service: PluginService = {
    contract: "yomni.filesystem.changes",
    apiVersion: 1,
    transport: "reference",
    methods: {
      barrier: {
        call: async (input, context) => {
          const value = input as { runId: string; token: string };
          for (const listener of this.listeners)
            if (
              !listener.signal.aborted &&
              listener.projectId === context.projectId &&
              listener.sessionId === context.sessionId
            )
              listener.emit({ type: "barrier", ...value });
          return true;
        },
      },
    },
    events: {
      applied: {
        timeoutMs: 0,
        subscribe: (emit, context) => {
          const listener: Listener = {
            projectId: context.projectId,
            sessionId: context.sessionId,
            signal: context.signal,
            emit: emit as Listener["emit"],
          };
          this.listeners.add(listener);
          return () => this.listeners.delete(listener);
        },
      },
    },
  };

  publish(context: ToolContext, changes: readonly FileChange[]): void {
    if (!context.toolCallId || !this.hasSubscribers(context)) return;
    const listeners = [...this.listeners].filter(
      (listener) =>
        !listener.signal.aborted &&
        listener.projectId === context.projectId &&
        listener.sessionId === context.sessionId,
    );
    if (!listeners.length) return;
    for (const change of changes) {
      const value: AppliedFileChange = {
        type: "change",
        projectId: context.projectId,
        sessionId: context.sessionId,
        runId: context.runId,
        toolCallId: context.toolCallId,
        path: change.path,
        before: change.before?.text ?? null,
        after: change.after,
      };
      for (const listener of listeners) {
        try {
          listener.emit(value);
        } catch (error) {
          console.warn("File change event delivery failed", error);
        }
      }
    }
  }

  publishPreview(
    context: ToolContext,
    preview?: { path: string; added?: number; removed?: number },
  ): void {
    if (!context.toolCallId || !this.hasSubscribers(context)) return;
    const value: PreviewFileChange = preview
      ? {
          type: "preview",
          runId: context.runId,
          toolCallId: context.toolCallId,
          path: preview.path,
          added: preview.added,
          removed: preview.removed,
        }
      : {
          type: "preview-clear",
          runId: context.runId,
          toolCallId: context.toolCallId,
        };
    for (const listener of this.listeners)
      if (
        !listener.signal.aborted &&
        listener.projectId === context.projectId &&
        listener.sessionId === context.sessionId
      )
        listener.emit(value);
  }
}
