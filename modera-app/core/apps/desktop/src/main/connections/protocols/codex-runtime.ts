import type {
  AgentEvent,
  AgentRuntime,
  ModelRequest,
  StartRunInput,
  ToolContext,
} from "@modera/contracts";
import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";

import { codexUsage } from "./usage";
import { codexTool } from "./tool-events";
import { imageInput } from "./image-input";
import { fileInput, fileReferences } from "./file-input";
import { codexWriterRequest } from "./codex-writer";
import { executionModeInstructions } from "../../services/execution-mode";
import type { RuntimePorts, ThreadBinding } from "../adapter";
export type { ThreadBinding } from "../adapter";
export interface CodexRuntimePorts extends RuntimePorts {
  connect(): Promise<AgentRpc>;
  load(sessionId: string): Promise<ThreadBinding | undefined>;
  save(sessionId: string, binding: ThreadBinding): Promise<void>;
  approve(input: unknown, context: ToolContext): Promise<boolean>;
}
/** External agent owns its tools and context; Modera owns persistence and approval UI. */
export class CodexRuntime implements AgentRuntime {
  constructor(
    private readonly ports: CodexRuntimePorts,
    private readonly selection: StartRunInput["selection"],
    private readonly executionMode: StartRunInput["executionMode"] = "default",
  ) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    request.signal.throwIfAborted();
    const rpc = await this.ports.connect();
    let wake: (() => void) | undefined;
    const queue: RpcMessage[] = [];
    let usage: ReturnType<typeof codexUsage>;
    let reasoningSource: "summary" | "text" | undefined;
    let threadId = "";
    let turnId = "";
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let interruption: Promise<unknown> | undefined;
    const unsubscribe = rpc.subscribe((message) => {
      queue.push(message);
      wake?.();
    });
    const abort = () => {
      if (threadId && turnId) {
        const deadline = new Promise<void>((resolve) => {
          watchdog = setTimeout(resolve, 1500);
        });
        interruption = Promise.race([
          rpc
            .request("turn/interrupt", { threadId, turnId })
            .catch(() => undefined),
          deadline,
        ]);
      } else rpc.close();
      wake?.();
    };
    request.signal.addEventListener("abort", abort, { once: true });
    try {
      request.signal.throwIfAborted();
      const binding = await this.ports.load(request.sessionId);
      const approvalMode = this.ports.approvalMode?.() ?? "ask";
      const threadParams = {
        ...(binding ? { threadId: binding.threadId } : {}),
        model: this.selection.model,
        cwd: request.workspacePath,
        approvalPolicy: this.executionMode === "plan" || approvalMode === "full" ? "never" : "on-request",
        approvalsReviewer: "user",
        sandbox: this.executionMode === "plan" ? "read-only" : approvalMode === "full" ? "danger-full-access" : "workspace-write",
      };
      const thread = binding
        ? await codexWriterRequest<any>(
            rpc,
            "thread/resume",
            threadParams,
            request.signal,
          )
        : await rpc.request<any>("thread/start", threadParams);
      threadId = thread.thread.id;
      if (binding?.pending) {
        const turns = thread.thread.turns;
        const lastTurn = Array.isArray(turns) ? turns.at(-1) : undefined;
        if (
          !lastTurn ||
          lastTurn.status === "inProgress" ||
          lastTurn.status === "completed"
        ) {
          throw new Error(
            "上次 CLI 任务结果未在 Modera 确认，请先在 Codex 检查任务并新建对话，避免重复执行",
          );
        }
      }
      const index = binding
        ? request.messages.findIndex((m) => m.id === binding.lastMessageId)
        : -1;
      if (binding && index < 0)
        throw new Error(
          "Codex conversation diverged; start a new conversation",
        );
      const pending = request.messages
        .slice(index + 1)
        .filter((m) => m.role === "user" || !binding);
      const text = pending
        .map((m) => (binding ? m.content : `${m.role}: ${m.content}`))
        .join("\n\n");
      const last = request.messages.at(-1)!;
      const images = await imageInput(request, this.ports, binding);
      const files = await fileInput(request, this.ports, binding);
      // Save the binding before starting: a crashed request is never silently replayed.
      await this.ports.save(request.sessionId, {
        threadId,
        lastMessageId: last.id,
        pending: true,
      });
      const started = await codexWriterRequest<any>(
        rpc,
        "turn/start",
        {
          threadId,
          model: this.selection.model,
        ...(this.selection.cliReasoning
          ? { effort: this.selection.cliReasoning, summary: "auto" }
            : {}),
          input: [
            {
              type: "text",
              text: (executionModeInstructions(this.executionMode) ? `[Execution mode]\n${executionModeInstructions(this.executionMode)}\n\n` : "") + text + fileReferences(files),
              text_elements: [],
            },
            ...images.map((image) => ({
              type: "localImage",
              path: image.path,
            })),
          ],
        },
        request.signal,
      );
      turnId = started.turn.id;
      while (true) {
        request.signal.throwIfAborted();
        if (!queue.length)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        wake = undefined;
        request.signal.throwIfAborted();
        const message = queue.shift();
        if (!message) continue;
        const params = message.params ?? {};
        if (message.method === "connection/closed")
          throw new Error(String(params.message));
        if (params.threadId && params.threadId !== threadId) continue;
        if (message.id !== undefined && message.method) {
          if (
            [
              "item/commandExecution/requestApproval",
              "item/fileChange/requestApproval",
            ].includes(message.method)
          ) {
            const allow = await this.ports.approve(params, request);
            rpc.reply(message.id, { decision: allow ? "accept" : "decline" });
          } else
            rpc.reject(message.id, "Unsupported interactive request in Modera");
          continue;
        }
        if (message.method === "thread/tokenUsage/updated")
          usage = codexUsage(params.tokenUsage?.last);
        const tool = codexTool(message.method ?? "", params);
        if (tool) yield tool;
        if (message.method === "item/agentMessage/delta") {
          yield { type: "text-delta", text: String(params.delta ?? "") };
        } else if (message.method === "item/reasoning/summaryTextDelta") {
          if (!reasoningSource || reasoningSource === "summary") {
            reasoningSource = "summary";
            yield { type: "thinking-delta", text: String(params.delta ?? "") };
          }
        } else if (message.method === "item/reasoning/textDelta") {
          if (!reasoningSource || reasoningSource === "text") {
            reasoningSource = "text";
            yield { type: "thinking-delta", text: String(params.delta ?? "") };
          }
        } else if (message.method === "item/reasoning/summaryPartAdded") {
          if (reasoningSource === "summary")
            yield { type: "thinking-delta", text: "\n\n" };
        } else if (
          message.method === "turn/completed" &&
          params.turn?.id === turnId
        ) {
          if (params.turn.status !== "completed")
            throw new Error(
              params.turn.error?.message ?? `Codex turn ${params.turn.status}`,
            );
          await this.ports.save(request.sessionId, {
            threadId,
            lastMessageId: last.id,
          });
          yield { type: "completed", ...(usage ? { usage } : {}) };
          break;
        }
      }
    } finally {
      request.signal.removeEventListener("abort", abort);
      if (interruption) await interruption;
      if (watchdog) clearTimeout(watchdog);
      unsubscribe();
      rpc.close();
      await rpc.waitForExit?.();
    }
  }
}
