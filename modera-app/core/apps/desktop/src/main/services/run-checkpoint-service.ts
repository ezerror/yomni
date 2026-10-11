import type {
  ChatMessage,
  PendingRunObservation,
  RunId,
  SessionId,
} from "@modera/contracts";
import type { ConversationService } from "./conversation-service";

export interface PendingTerminal {
  readonly observation?: PendingRunObservation;
  readonly projectId: string;
  readonly runId: RunId;
  readonly status: "completed" | "cancelled" | "failed";
  readonly message?: ChatMessage;
  readonly error?: string;
}

interface PendingStart {
  readonly projectId: string;
  readonly runId: RunId;
}

export class TerminalPersistenceError extends Error {
  constructor(cause: unknown) {
    super("Run terminal state could not be confirmed", { cause });
    this.name = "TerminalPersistenceError";
  }
}

/** Tracks uncertain writes until the authoritative conversation can confirm them. */
export class RunCheckpointService {
  private readonly terminals = new Map<SessionId, PendingTerminal>();
  private readonly starts = new Map<SessionId, PendingStart>();

  constructor(private readonly conversations: ConversationService) {}

  hasPending(sessionId: SessionId): boolean {
    return this.starts.has(sessionId) || this.terminals.has(sessionId);
  }

  markStart(sessionId: SessionId, projectId: string, runId: RunId): void {
    this.starts.set(sessionId, { projectId, runId });
  }

  clearStart(sessionId: SessionId, runId: RunId): void {
    if (this.starts.get(sessionId)?.runId === runId)
      this.starts.delete(sessionId);
  }

  async reconcileStart(sessionId: SessionId, projectId: string): Promise<void> {
    const pending = this.starts.get(sessionId);
    if (!pending) return;
    if (pending.projectId !== projectId) throw new Error("对话不属于该项目");
    try {
      await this.conversations.reconcileUnstartedRun(
        sessionId,
        projectId,
        pending.runId,
      );
      if (this.starts.get(sessionId) === pending) this.starts.delete(sessionId);
    } catch {
      throw new Error("上次任务启动状态仍无法确认；请检查存储后重试");
    }
  }

  async persistTerminal(
    sessionId: SessionId,
    terminal: PendingTerminal,
  ): Promise<void> {
    this.terminals.set(sessionId, terminal);
    try {
      await this.conversations.finishRun(
        sessionId,
        terminal.projectId,
        terminal.runId,
        terminal.status,
        terminal.message,
        terminal.error,
        terminal.observation,
      );
    } catch (error) {
      throw new TerminalPersistenceError(error);
    }
    if (this.terminals.get(sessionId) === terminal)
      this.terminals.delete(sessionId);
  }

  async reconcileTerminal(
    sessionId: SessionId,
    projectId: string,
  ): Promise<void> {
    const terminal = this.terminals.get(sessionId);
    if (!terminal) return;
    if (terminal.projectId !== projectId) throw new Error("对话不属于该项目");
    try {
      await this.persistTerminal(sessionId, terminal);
    } catch {
      throw new Error("上次任务终态仍无法保存；请检查存储后重试");
    }
  }
}
