import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import type {
  PluginContext,
  PluginTerminalPort,
  ServiceCallContext,
  ToolContext,
} from "@yomni/contracts";
import type { ConversationWorkflowSnapshot } from "@yomni/contracts/conversation-workflow";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";
import { displayMessageContent } from "@yomni/plugin-sdk/conversation-content";

interface Scope {
  projectId: string;
  sessionId: string;
}

function printable(value: string) {
  return stripVTControlCharacters(value)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .replace(/\r?\n/g, "\r\n");
}

/** An interactive terminal stream for a host-owned conversation. Input remains bound to that conversation's executor. */
export class ConversationTerminals {
  constructor(
    private readonly host: PluginContext & DesktopPluginCapabilities,
  ) {}

  private async read(scope: Scope) {
    const service = this.host.services?.terminalConversations;
    if (!service)
      throw new Error("Enable the conversation provider for this terminal.");
    const doc = (await service.call(
      "get",
      { args: [scope.sessionId] },
      { ...scope, signal: this.host.signal },
    )) as ConversationWorkflowSnapshot | null;
    if (
      !doc ||
      doc.deletedAt ||
      doc.archived ||
      doc.id !== scope.sessionId ||
      doc.projectId !== scope.projectId ||
      !doc.scheduledSource
    )
      throw new Error("This task conversation is unavailable.");
    return doc;
  }

  async open(context: ServiceCallContext, reveal = false) {
    if (!context.projectId || !context.sessionId || !this.host.panels)
      throw new Error("Open a project task first.");
    const scope = {
      projectId: context.projectId,
      sessionId: context.sessionId,
    };
    const doc = await this.read(scope);
    if (doc.scheduledSource!.owner !== context.caller)
      throw new Error("The task belongs to another provider.");
    context.signal.throwIfAborted();
    const terminalId = "conversation:" + scope.sessionId;
    const resource = JSON.stringify({ conversationTerminal: scope.sessionId });
    const bound: ToolContext = {
      ...scope,
      runId: "",
      signal: context.signal,
      ...(doc.workspaceBinding?.path
        ? { workspacePath: doc.workspaceBinding.path }
        : {}),
    };
    if (reveal) {
      if (!this.host.panels.revealTask) throw new Error("Task panel navigation is unavailable.");
      const { taskId, workbenchId } = doc.scheduledSource!;
      await this.host.panels.revealTask("yomni.terminal.panel", resource, { taskId, workbenchId });
    } else {
      await this.host.panels.open("yomni.terminal.panel", resource, bound);
    }
    return { terminalId };
  }

  private async submit(scope: Scope, text: string, id: string) {
    const doc = await this.read(scope);
    const selection =
      doc.delegateExecution?.selection ??
      doc.executionBinding?.execution.selection;
    const input = this.host.services?.terminalConversationInput;
    if (!selection || !input) throw new Error("Wait for the task to start.");
    const bound = { ...scope, signal: this.host.signal };
    try {
      await input.call(
        "start",
        {
          sessionId: scope.sessionId,
          content: text,
          selection,
          idempotencyKey: id,
        },
        bound,
      );
    } catch (error) {
      const control = this.host.services?.terminalConversationControl;
      if (
        !String(error).includes("CONVERSATION_INPUT_BUSY") ||
        !doc.run ||
        !control
      )
        throw error;
      await control.call(
        "enqueue",
        {
          args: [
            {
              ...scope,
              runId: doc.run.runId,
              content: text,
              messageId: id,
              timing: "steer",
            },
          ],
        },
        bound,
      );
    }
  }

  async prepare(sessionId: string, context: ToolContext) {
    if (sessionId !== context.sessionId || !context.projectId)
      throw new Error("Open the terminal in its task conversation.");
    const scope = { sessionId, projectId: context.projectId };
    const doc = await this.read(scope);
    return {
      id: "conversation:" + sessionId,
      port: (zh: boolean) =>
        new ConversationTerminalPort(
          sessionId,
          doc,
          zh,
          this.host.signal,
          () => this.read(scope),
          (text, id) => this.submit(scope, text, id),
        ),
    };
  }
}

type Output = Parameters<PluginTerminalPort["subscribe"]>[0];

export class ConversationTerminalPort implements PluginTerminalPort {
  private readonly listeners = new Set<Output>();
  private draft = "";
  private notice = "";
  private screen = "";
  private cursor = 0;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private writing = Promise.resolve();
  private readonly abort = () => this.close();
  constructor(
    private readonly sessionId: string,
    private doc: ConversationWorkflowSnapshot,
    private readonly zh: boolean,
    private readonly signal: AbortSignal,
    private readonly read: () => Promise<ConversationWorkflowSnapshot>,
    private readonly submit: (text: string, id: string) => Promise<void>,
  ) {
    signal.throwIfAborted();
    signal.addEventListener("abort", this.abort, { once: true });
    this.redraw();
  }

  private get id() {
    return "conversation:" + this.sessionId;
  }

  private redraw() {
    if (this.closed) return;
    const transcript = this.doc.messages
      .slice(-80)
      .filter(
        (item) =>
          (item.role === "assistant" || item.role === "user") &&
          !item.setupActivity &&
          !item.runInterruption &&
          !item.delegationReport &&
          !item.continuationOf &&
          displayMessageContent(item),
      )
      .map(
        (item) =>
          (item.role === "user" ? "> " : "") +
          displayMessageContent(item).slice(-16000),
      )
      .join("\n\n")
      .slice(-64000);
    const run = this.doc.run;
    const live =
      run?.status === "running" && run.content
        ? "\n\n" + run.content.slice(-16000)
        : "";
    const screen =
      "\x1b[2J\x1b[H" +
      printable(transcript + live) +
      "\r\n\r\n" +
      (this.notice ? printable(this.notice) + "\r\n" : "") +
      "> " +
      printable(this.draft);
    if (screen === this.screen) return;
    const offset = this.cursor;
    this.screen = screen;
    this.cursor += screen.length;
    for (const listener of this.listeners)
      listener({ id: this.id, data: screen, offset });
  }

  private async poll() {
    try {
      this.doc = await this.read();
      this.redraw();
    } catch {
      this.notice = this.zh
        ? "无法读取任务会话。"
        : "Task conversation is unavailable.";
      this.redraw();
    }
    if (!this.closed && this.listeners.size)
      this.timer = setTimeout(() => {
        void this.poll();
      }, 1000);
  }

  snapshot() {
    return {
      id: this.id,
      shell: "Yomni",
      cwd: this.doc.workspaceBinding?.path ?? "",
      raw: this.screen,
      baseOffset: this.cursor - this.screen.length,
      nextCursor: this.cursor,
      alive: !this.closed,
      exitCode: this.closed ? 0 : null,
    };
  }

  subscribe(output: Output) {
    this.listeners.add(output);
    if (this.listeners.size === 1) {
      clearTimeout(this.timer);
      void this.poll();
    }
    return () => {
      this.listeners.delete(output);
      if (!this.listeners.size) clearTimeout(this.timer);
    };
  }

  resize() {
    /* The terminal renderer wraps text at its current width. */
  }

  write(data: string) {
    if (this.closed || this.signal.aborted) return;
    // Strip cursor movement and bracketed-paste delimiters before editing a single line.
    const input = stripVTControlCharacters(data).replace(/\r\n/g, "\r");
    for (const ch of input) {
      if (ch === "\r" || ch === "\n") {
        const line = this.draft.trim();
        if (line) {
          const id = randomUUID();
          this.writing = this.writing
            .then(async () => {
              await this.submit(line, id);
              this.notice = "";
            })
            .catch(() => {
              this.notice = this.zh
                ? "消息投递未确认。请先检查任务会话。"
                : "Delivery is unconfirmed. Check the task conversation.";
            })
            .finally(() => this.redraw());
        }
        this.draft = "";
      } else if (ch === "\b" || ch === "\x7f")
        this.draft = Array.from(this.draft).slice(0, -1).join("");
      else if (ch === "\x03") this.draft = "";
      else if (ch >= " " && this.draft.length < 16000) this.draft += ch;
    }
    this.redraw();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.listeners.clear();
    this.signal.removeEventListener("abort", this.abort);
  }
}
