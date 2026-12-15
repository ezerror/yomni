import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type {
  AgentEvent,
  AgentToolExecutor,
  ChatMessage,
  ModelRequest,
  ToolCall,
  ToolContext,
  ToolDefinition,
} from "@yomni/contracts";
import { isToolSetupRequiredResult } from "@yomni/contracts/tool-provider";
import { toolResultImages } from "./tool-result-images";
import { EventQueue } from "../transport/event-queue";
import { readAnswers, toolQuestions, type AskNative } from "./native-questions";

export const hostToolServerName = "yomni";
export const hostToolTokenEnv = "YOMNI_HOST_TOOL_TOKEN";
export const claudeHostToolPrefix = `mcp__${hostToolServerName}__`;
const errorResult = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text }],
});

function requiresSetup(content: string): boolean {
  try {
    return isToolSetupRequiredResult(JSON.parse(content));
  } catch {
    return false;
  }
}

type GatewayEvent =
  | { native: IteratorResult<AgentEvent> }
  | { checkpoint: AgentEvent; persist(): void };

const loadMcp = () => Promise.all([
  import("@modelcontextprotocol/sdk/server/index.js"),
  import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
  import("@modelcontextprotocol/sdk/types.js"),
]);

export interface HostToolEndpoint {
  url: string;
  token: string;
}

/** An MCP server and event stream scoped to one host-authorized run. */
export class HostToolGateway {
  private mcp?: Awaited<ReturnType<typeof loadMcp>>;
  private readonly token = randomUUID();
  private readonly events = new EventQueue<GatewayEvent>();
  private readonly controller = new AbortController();
  private readonly context: ToolContext;
  private readonly receipts = new Map<string, Promise<CallToolResult>>();
  private pending = Promise.resolve<unknown>(undefined);
  private finished = false;
  private activeQuestion: { call: Promise<unknown>; controller: AbortController } | undefined;
  private readonly server = createServer((req, res) => {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const provided = Buffer.from(req.headers.authorization ?? "");
    if (
      provided.length !== expected.length ||
      !timingSafeEqual(provided, expected)
    ) {
      res.writeHead(401).end();
      return;
    }
    const address = this.server.address() as AddressInfo | null;
    if (
      req.headers.origin ||
      !address ||
      req.headers.host !== `127.0.0.1:${address.port}`
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    void this.serve(req, res);
  });

  constructor(
    private readonly request: ModelRequest,
    private readonly executor: AgentToolExecutor,
    private readonly maxResultTokens?: number,
    private readonly readImage?: (id: string) => Promise<import("@yomni/contracts").ToolImage>,
  ) {
    const { sessionId, projectId, runId, workspacePath, messages } = request;
    const user = [...messages]
      .reverse()
      .find((message) => message.role === "user" && !message.delegationReport);
    this.context = {
      sessionId,
      runId,
      ...(projectId ? { projectId } : {}),
      ...(workspacePath ? { workspacePath } : {}),
      signal: AbortSignal.any([request.signal, this.controller.signal]),
      ...(user ? { userMessage: { id: user.id, text: user.content } } : {}),
    };
  }

  async open(): Promise<HostToolEndpoint> {
    this.context.signal.throwIfAborted();
    this.mcp = await loadMcp();
    this.context.signal.throwIfAborted();
    const listening = once(this.server, "listening");
    this.server.listen(0, "127.0.0.1");
    await listening;
    const { port } = this.server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}/mcp`, token: this.token };
  }

  close(): void {
    this.controller.abort();
    this.server.close();
    this.server.closeAllConnections();
  }

  async *merge(
    next: () => Promise<IteratorResult<AgentEvent>>,
  ): AsyncIterable<AgentEvent> {
    // Drain any prepared question before propagating completion or failure.
    // Awaiting it inside the consumer would block its own tool-finished row.
    const finish = (publish: () => void) => {
      this.finished = true;
      const current = this.activeQuestion;
      if (!current) return publish();
      current.controller.abort();
      void current.call.then(publish, error => this.events.fail(error));
    };
    const advance = () => {
      void next().then(
        (native) => {
          if (native.done || native.value.type === "completed") finish(() => this.events.push({ native }));
          else this.events.push({ native });
        },
        (error: Error) => finish(() => this.events.fail(error)),
      );
    };
    advance();
    for (;;) {
      const event = await this.events.take(this.context.signal);
      if ("native" in event) {
        if (event.native.done) return;
        yield event.native.value;
        advance();
      } else {
        yield event.checkpoint;
        // The stream consumer commits each checkpoint before requesting another event.
        event.persist();
      }
    }
  }

  private async serve(
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) {
    const [{ Server }, { StreamableHTTPServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = this.mcp!;
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    const mcp = new Server(
      { name: "Yomni", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    res.once("close", () => {
      void mcp.close();
    });
    mcp.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.availableTools().map((tool) => ({
        name: tool.id,
        description: tool.description,
        inputSchema: {
          ...tool.inputSchema,
          type: "object",
        } as Tool["inputSchema"],
      })),
    }));
    mcp.setRequestHandler(
      CallToolRequestSchema,
      ({ params }, { requestId }) => {
        return this.enqueue(requestId, params.name, params.arguments ?? {});
      },
    );
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      // The SDK declares its optional Node transport callbacks differently from Transport.
      await mcp.connect(transport as Transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  }

  private availableTools(): readonly ToolDefinition[] {
    this.context.signal.throwIfAborted();
    return this.executor.definitions(this.context);
  }

  /** Native prompts share the run's authorization, receipt and persistence path with MCP tools. */
  questionHandler(): AskNative | undefined {
    const name = "ask_user_question";
    if (!this.availableTools().some(tool => tool.id === name)) return;
    return async (key, questions, signal) => {
      const result = await this.enqueue(key, name, toolQuestions(questions), "native", signal);
      const first = result.content[0];
      return !result.isError && first?.type === "text" ? readAnswers(first.text) : null;
    };
  }

  private enqueue(id: string | number, name: string, input: Record<string, unknown>, source = "mcp", signal?: AbortSignal) {
    const key = JSON.stringify([source, id, name, input]);
    const receipt = this.receipts.get(key);
    if (receipt) return receipt;
    // Commit one tool round at a time, even when the CLI sends parallel calls.
    const result = this.pending.then(() => {
      if (source !== "native") return this.call(name, input, signal);
      if (this.finished) return errorResult("The question was withdrawn.");
      const controller = new AbortController();
      const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const call = this.call(name, input, active);
      this.activeQuestion = {call,controller};
      return call.finally(() => {
        if (this.activeQuestion?.call === call) this.activeQuestion = undefined;
      });
    });
    this.pending = result.catch(() => undefined);
    this.receipts.set(key, result);
    return result;
  }

  private async checkpoint(checkpoint: AgentEvent): Promise<void> {
    const { signal } = this.context;
    signal.throwIfAborted();
    let abort: (() => void) | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        this.events.push({ checkpoint, persist: resolve });
      });
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  private async call(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    signal?.throwIfAborted();
    const tool = this.availableTools().find(({ id }) => id === name);
    if (!tool)
      return errorResult(
        "This tool is unavailable in the current conversation.",
      );
    const call: ToolCall = {
      id: randomUUID(),
      name,
      input,
      executionOrigin: "yomni-plugin",
    };
    const message = () => ({
      id: randomUUID(),
      sourceRunId: this.request.runId,
      content: "",
      createdAt: new Date().toISOString(),
    });
    const assistant: ChatMessage = {
      ...message(),
      role: "assistant",
      toolCalls: [call],
    };
    await this.checkpoint({
      type: "tool-round-prepared",
      assistant,
      preserveDraft: true,
    });
    await this.checkpoint({ type: "tool-started", call });
    let content: string;
    let failed = false;
    const questionSignal = signal && AbortSignal.any([signal, this.context.signal]);
    let withdrawn: (() => void) | undefined;
    try {
      questionSignal?.throwIfAborted();
      const cancellation = questionSignal && new Promise<never>((_, reject) => {
        withdrawn = () => reject(questionSignal.reason);
        questionSignal.addEventListener("abort", withdrawn, { once:true });
      });
      const result = this.executor.execute(
        call,
        {
          ...this.context,
          ...(questionSignal && { signal: questionSignal }),
          ...(this.request.reportToolProgress
            ? {
                reportProgress: (value) =>
                  this.request.reportToolProgress!(call.id, value),
              }
            : {}),
        },
        undefined,
        this.maxResultTokens,
      );
      content = await (cancellation ? Promise.race([result,cancellation]) : result);
      questionSignal?.throwIfAborted();
    } catch {
      this.context.signal.throwIfAborted();
      content = signal?.aborted ? "The question was withdrawn." : "The host tool could not complete.";
      failed = true;
    } finally {
      if (withdrawn) questionSignal?.removeEventListener("abort",withdrawn);
    }
    const result: ChatMessage = {
      ...message(),
      ...this.executor.completedCall(this.context.sessionId, call.id),
      ...(tool.contextCategory
        ? { contextCategory: tool.contextCategory }
        : {}),
      role: "tool",
      toolCallId: call.id,
      content,
    };
    await this.checkpoint({ type: "tool-finished", message: result });
    await this.checkpoint({
      type: "messages",
      messages: [assistant, result],
      preserveDraft: true,
    });
    failed ||= result.toolProvenance?.tool === name && requiresSetup(content);
    return {
      ...(failed ? { isError: true } : {}),
      content: [
        { type: "text", text: content },
        ...(await toolResultImages(result, this.readImage)).map(({ mimeType, data }) => ({
          type: "image" as const,
          mimeType,
          data,
        })),
      ],
    };
  }
}
