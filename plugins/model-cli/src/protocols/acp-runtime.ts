import { cliExitError } from "../transport/cli-transport-error";
import { randomUUID } from "node:crypto";
import { checkNativeHome } from "../native-session-home";
import {
  physicalPath,
  isRemotePath,
  resolve,
} from "@yomni/plugin-sdk/workspace-path";
import type {
  AgentEvent,
  AgentRuntime,
  ConnectionInspection,
  DiagnosticEvent,
  ModelRequest,
  StartRunInput,
} from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../adapter";
import type { NativeThreadLease } from "../cli-ownership";
import type { AgentRpc, RpcMessage } from "../transport/stdio-rpc";
import { acpFormElicitationPresentation, type NativeAnswers } from "./native-questions";
import { EventQueue } from "../transport/event-queue";
import {
  AcpOptionUpdates,
  checkAcpOptions,
  currentAcpModel,
  initializeAcp,
  modelMenu,
  selectAcpModel,
  selectAcpReasoning,
  selectAcpOption,
  selectAcpPermission,
  type AcpSession,
  type AcpHandshake,
} from "./acp-session";
import { acpTool } from "./tool-events";
import { AcpToolImages } from "./acp-tool-images";
import type { AcpToolFormat } from "./acp-tool-format";
import { imageInput } from "./image-input";
import { fileInput } from "./file-input";
import { pathToFileURL } from "@yomni/plugin-sdk/workspace-path";
import { harnessTurnInput, replacesLastInput } from "./session-input";
import { acpMcpServers } from "./acp-mcp";
import { AcpClient } from "./acp-client";
import { listedAcpFolder, type AcpFolderRefusal } from "./acp-reopen";

type Tool = Extract<AgentEvent, { type: "external-tool" }>;
type ContextUsage = Extract<AgentEvent, { type: "context-usage" }>;
const promptTimeoutMs = 30 * 60_000;

// Host dialogs can outlive the RPC that opened them. Keep consuming the
// stream even if a host ignores cancellation or rejects its answer later.
async function decision<T>(signal: AbortSignal, ask: () => Promise<T>) {
  if (signal.aborted) return;
  let cancel!: () => void;
  const withdrawn = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([withdrawn, ask()]);
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function acpTurnInput(request: ModelRequest, stored: ThreadBinding | undefined, resumable: boolean, budget?: number) {
  // Validate the last delivery even if this worker cannot resume. Starting a
  // fresh session must not resubmit an already delivered or uncertain input.
  const checked = harnessTurnInput(request, stored, budget);
  const latest = request.messages.at(-1)!;
  if (stored && !checked.binding && latest.contextMode !== "compiled" && !replacesLastInput(request, stored))
    throw new Error("CLI conversation diverged; start a new conversation");
  if (stored?.requireSameThread && !resumable)
    throw new Error("This agent version cannot resume the selected session in chat.");
  const prior = checked.binding;
  if (prior) {
    // The native session owns its own replies and tool results.
    const start = request.messages.findIndex(message => message.id === prior.lastMessageId);
    const users = request.messages.slice(start + 1).filter(message => message.role === "user");
    if (!users.length) throw new Error("This input has already been delivered to the CLI session.");
    if (!resumable) return harnessTurnInput(request, undefined, budget);
    return { ...checked, text: users.map(message => message.content).join("\n\n") };
  }
  if (!stored && request.messages.length === 1 && latest.role === "user")
    return { ...checked, text: "user: " + latest.content };
  return checked;
}

export interface AcpActivityProvider {
  readonly clientMeta?: Record<string, boolean>;
  open(sessionId: string, promptId?: string): {
    observe(method: string, params: Record<string, any>): Extract<AgentEvent, { type: "activity-message" }> | undefined;
    tool(event: Tool, update: Record<string, any>, params: Record<string, any>): Tool | undefined;
    children?: {
      finish(reason: string): boolean;
      readonly waiting: boolean;
      accepts?(method:string):boolean;
      drain?():Tool[];
      live?():string[];
      stop?(rpc: Pick<AgentRpc, "request">): Promise<DiagnosticEvent | undefined>;
    };
  };
}

export interface AcpDialect {
  name?: string;
  extensions?: {
    instructionMeta?(text: string, restoring: boolean, handshake: AcpHandshake): object | undefined;
    aroundOpen?(scope: {
      cwd: string;
      instructions: string | undefined;
      signal: AbortSignal;
      cleanupFailed(): void;
    }, open: () => Promise<AcpSession>): Promise<AcpSession>;
    clientMeta?: Record<string, boolean>;
    nativeRoot?(): string;
    dropsPromptImages?: boolean;
    permissionModes?: Record<import("@yomni/contracts").ApprovalMode, string>;
    settle?(method: string, params: unknown): { reply: object; text?: string } | undefined;
    authenticate?(rpc: AgentRpc, handshake: AcpHandshake): Promise<void>;
    catalog?(rpc: AgentRpc, handshake: AcpHandshake): Promise<ConnectionInspection["models"]>;
    sessionModels?(session: AcpSession): ConnectionInspection["models"];
    selection?(session: AcpSession, model: string, effort?: string): {
      model: string; effort?: string | undefined; options?: Record<string, string>;
    };
    promptIdentity?: boolean;
    turn?(scope: { session: AcpSession; handshake: AcpHandshake; promptId: string | undefined }):
      (method: string, params: Record<string, any>) => {
        failure?: DiagnosticEvent | undefined;
        context?: ContextUsage;
      } | undefined;
    replyNotice?(text: string): DiagnosticEvent | "retry" | undefined;
    rpcFailure?(error: unknown, sessionId: string): DiagnosticEvent | undefined;
    question?(method: string, params: unknown): {
      body: ReturnType<typeof acpFormElicitationPresentation>["body"];
      reply(response: NativeAnswers | null): object;
    } | undefined;
  };
  toolFormat?: AcpToolFormat;
  activity?: AcpActivityProvider;
  sessionInOtherFolder?: AcpFolderRefusal;
}

export class AcpRuntime implements AgentRuntime {
  constructor(
    private readonly connect: (cwd: string | undefined, signal: AbortSignal) => AgentRpc | Promise<AgentRpc>,
    private readonly ports: RuntimePorts,
    private readonly selection: StartRunInput["selection"],
    private readonly dialect: AcpDialect = {},
    private readonly instructions?: string,
    private readonly observeModels?: (models: ConnectionInspection["models"]) => void,
  ) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    request.signal.throwIfAborted();
    const resolveRoot = isRemotePath(request.workspacePath) ? undefined : this.dialect.extensions?.nativeRoot;
    const nativeRoot = resolveRoot?.();
    // A launcher can authenticate on startup, even before session/load.
    // Reject a moved account before starting a process, then check again
    // after the asynchronous handshake for changes during startup.
    const stored = await this.ports.load(request.sessionId);
    request.signal.throwIfAborted();
    checkNativeHome(stored?.nativeRoot, nativeRoot);
    checkNativeHome(nativeRoot, resolveRoot?.());
    const lease = nativeRoot ? this.ports.nativeThreads?.open(nativeRoot) : undefined;
    try {
      if (stored) lease?.claim(stored.threadId);
      yield* this.runSession(request, stored, nativeRoot, resolveRoot, lease);
    } finally {
      lease?.close();
    }
  }

  private async *runSession(
    request: ModelRequest,
    stored: ThreadBinding | undefined,
    nativeRoot: string | undefined,
    resolveRoot: (() => string) | undefined,
    lease: NativeThreadLease | undefined,
  ): AsyncIterable<AgentEvent> {
    const opening = this.connect(request.workspacePath, request.signal);
    const rpc = opening instanceof Promise ? await opening : opening;
    if (request.signal.aborted) {
      rpc.close();
      await rpc.waitForExit?.();
      request.signal.throwIfAborted();
    }
    const queue = new EventQueue<RpcMessage>();
    const ended = new AbortController();
    const active = AbortSignal.any([request.signal, ended.signal]);
    let sessionId = "";
    let streaming = false;
    let parentEnded = false;
    let stopChildren: (() => Promise<unknown>) | undefined;
    let closing: Promise<unknown> | undefined;
    let childTimer: ReturnType<typeof setTimeout> | undefined;
    let prompt: Promise<{ stopReason: string }> | undefined;
    let checkpoint: ThreadBinding | undefined;
    let configurations = new AcpOptionUpdates();
    const titles = new Map<string, string>();
    let movedTo: string | undefined;
    let failure: DiagnosticEvent | undefined;
    let retry = 0;
    let retrying = false;
    const toolImages = new AcpToolImages(this.ports.inspectImage);
    const client = new AcpClient(
      request.workspacePath ?? process.cwd(),
      this.ports,
      request,
    );
    const unsubscribe = rpc.subscribe((message) => {
      if (!streaming) configurations.receive(message);
      if (message.method === "connection/closed") {
        ended.abort();
        queue.fail(message.transportError instanceof Error ? message.transportError
          : cliExitError(String(message.params?.message ?? "ACP connection closed")));
      } else if (message.id !== undefined && message.method && !streaming)
        rpc.reject(message.id, "Session setup cannot request client actions");
      else if (streaming && message.method !== "yomni/completed") queue.push(message);
      else if (message.method === "session/update" &&
          message.params?.update?.sessionUpdate === "session_info_update") {
        // A restored title is useful. Historical provider retries are not live.
        const { sessionId, update } = message.params;
        if (typeof sessionId === "string" && typeof update.title === "string" && update.title.trim())
          titles.set(sessionId, update.title);
      }
    });
    const abort = () => {
      if (parentEnded) closing = stopChildren?.();
      else if (streaming && !ended.signal.aborted) rpc.notify("session/cancel", { sessionId });
      else rpc.close();
    };
    request.signal.addEventListener("abort", abort, { once: true });
    try {
      const extensions = this.dialect.extensions;
      const handshake = await initializeAcp(rpc, true, extensions?.clientMeta ?? this.dialect.activity?.clientMeta, !!this.ports.ask);
      if (extensions?.authenticate) await extensions.authenticate(rpc, handshake);
      request.signal.throwIfAborted();
      checkNativeHome(nativeRoot, resolveRoot?.());
      const resumable = handshake.agentCapabilities?.loadSession ||
        handshake.agentCapabilities?.sessionCapabilities?.resume;
      const input = acpTurnInput(request, stored, !!resumable, this.ports.historyInputBudget);
      const { binding } = input;
      const projected = binding ? request : { ...request, messages: input.messages };
      const images = await imageInput(projected, this.ports, binding);
      const files = await fileInput(projected, this.ports, binding, request);
      if (
        images.length &&
        (extensions?.dropsPromptImages || !handshake.agentCapabilities?.promptCapabilities?.image)
      )
        throw new Error("This ACP CLI does not support images");
      const workspace = request.workspacePath ?? process.cwd();
      const cwd = physicalPath(workspace)!;
      const servers = (await this.ports.mcpServers?.(request)) ?? [];
      const params = { cwd, mcpServers: acpMcpServers(handshake, servers, cwd) };
      const open = (method: string, input: typeof params & {sessionId?: string}) => {
        const start = () => {
          request.signal.throwIfAborted();
          const meta = this.instructions &&
            extensions?.instructionMeta?.(this.instructions, method !== "session/new", handshake);
          return rpc.request<AcpSession>(method, meta ? { ...input, _meta:meta } : input);
        };
        if (!extensions?.aroundOpen || !request.workspacePath || isRemotePath(workspace)) return start();
        return extensions.aroundOpen({
          cwd:input.cwd, instructions:this.instructions, signal:request.signal,
          cleanupFailed: () => this.ports.diagnostic?.({
            level:"warn", operation:"cli.acp.open-cleanup", code:"STORAGE_FAILED",
          },request.sessionId),
        },start);
      };
      request.signal.throwIfAborted();
      let session: AcpSession;
      if (binding) {
        sessionId = binding.threadId;
        const capabilities = handshake.agentCapabilities?.sessionCapabilities;
        const method = capabilities?.resume ? "session/resume" : "session/load";
        let resumed: AcpSession;
        try {
          resumed = await open(method, { ...params, sessionId });
        } catch (error) {
          request.signal.throwIfAborted();
          if (!capabilities?.list || typeof capabilities.list !== "object" ||
              !this.dialect.sessionInOtherFolder?.(error, sessionId, cwd)) throw error;
          movedTo = await listedAcpFolder(rpc, sessionId, workspace, request.signal);
          if (!movedTo) throw new Error("The CLI session folder could not be verified. Open the original project and retry.");
          // Never carry a failed attempt's replayed options or title into the
          // successful open, even if both attempts name the same session.
          configurations = new AcpOptionUpdates();
          titles.clear();
          request.signal.throwIfAborted();
          resumed = await open(method, {
            sessionId, cwd: movedTo, mcpServers: acpMcpServers(handshake, servers, movedTo),
          });
        }
        if (resumed?.sessionId !== undefined && resumed.sessionId !== sessionId)
          throw new Error("The agent returned a different session while resuming.");
        // A saved menu does not prove the current process restored its values.
        session = { ...resumed, sessionId };
      } else {
        session = await open("session/new", params);
        sessionId = session.sessionId;
      }
      if (!sessionId) throw new Error("ACP did not return a session ID");
      lease?.claim(sessionId);
      session = configurations.take(session);
      if (this.observeModels && !isRemotePath(request.workspacePath) && extensions?.sessionModels) {
        request.signal.throwIfAborted();
        checkNativeHome(nativeRoot, resolveRoot?.());
        this.observeModels(extensions.sessionModels(session).map(model => ({
          ...model, images: !extensions.dropsPromptImages && handshake.agentCapabilities?.promptCapabilities?.image === true,
        })));
      }
      const choice = extensions?.selection?.(session, this.selection.model, this.selection.cliReasoning)
        ?? { model: this.selection.model, effort: this.selection.cliReasoning };
      const selected = currentAcpModel(session) === choice.model;
      const model = selected || session.models || modelMenu(session) ? choice.model : undefined;
      const options: Record<string, string> = {};
      request.signal.throwIfAborted();
      if (!selected) {
        const changed = await selectAcpModel(rpc, session, choice.model);
        session = checkAcpOptions(session, configurations.take(changed), { model });
      }
      for (const [id, value] of Object.entries(choice.options ?? {})) {
        request.signal.throwIfAborted();
        const changed = await selectAcpOption(rpc, session, id, value);
        options[id] = value;
        session = checkAcpOptions(session, configurations.take(changed), { model, options });
      }
      request.signal.throwIfAborted();
      const expected = { model, options, effort: choice.effort };
      const adjusted = await selectAcpReasoning(rpc, session, choice.effort, selected);
      session = checkAcpOptions(session, configurations.take(adjusted), expected);
      let selectedMode: string | undefined;
      if (extensions?.permissionModes) {
        request.signal.throwIfAborted();
        const mode = request.workspaceGuard === "allow" ? "full" : request.workspaceGuard ?? this.ports.approvalMode?.() ?? "ask";
        selectedMode = extensions.permissionModes[mode];
        const confirmed = await selectAcpPermission(rpc, session, configurations, selectedMode);
        session = checkAcpOptions(session, confirmed, expected);
      }
      request.signal.throwIfAborted();
      checkpoint = {
        ...(nativeRoot && { nativeRoot }),
        adapterState: { configOptions: session.configOptions },
        threadId: sessionId,
        ...input.checkpoint,
        ...(binding?.requireSameThread ? { requireSameThread: true } : {}),
      };
      const pending = { ...checkpoint, pending: true };
      const promptId = extensions?.promptIdentity ? randomUUID() : undefined;
      const activity = this.dialect.activity?.open(sessionId, promptId);
      const children = activity?.children;
      if (children?.stop) stopChildren = async () => {
        const diagnostic = await children.stop?.(rpc);
        if (diagnostic) this.ports.diagnostic?.(diagnostic, request.sessionId);
      };
      else if (handshake.agentCapabilities?.sessionCapabilities?.close && children?.live)
        stopChildren = () => Promise.allSettled((children.live?.() ?? []).map(id =>
          rpc.request("session/close", {sessionId:id}, 1500)));
      const promptParams = {
        sessionId,
        ...(promptId && { _meta: { promptId, requestId: promptId } }),
        prompt: [
          { type: "text", text: input.text },
          ...images.map((image) => ({
            type: "image",
            data: image.data,
            mimeType: image.mimeType,
          })),
          ...files.map((file) => ({
            type: "resource_link",
            uri: pathToFileURL(
              isRemotePath(request.workspacePath)
                ? resolve(request.workspacePath, file.path)
                : file.path,
            ).href,
            name: file.name,
            mimeType: file.mimeType,
            size: file.size,
          })),
        ],
      };
      const observeTurn = extensions?.turn?.({ session, handshake, promptId });
      let context: ContextUsage | undefined;
      try {
        await this.ports.save(request.sessionId, pending);
        request.signal.throwIfAborted();
        if (ended.signal.aborted) throw new Error("The agent disconnected before sending. Retry this message.");
        checkAcpOptions(session, configurations.take(session), { ...expected, mode: selectedMode });
        checkNativeHome(nativeRoot, resolveRoot?.());
      } catch (error) {
        await this.ports.restoreUnsent?.(request.sessionId, pending, stored);
        throw error;
      }
      const title = titles.get(sessionId);
      if (title) queue.push({ method: "session/update", params: {
        sessionId, update: { sessionUpdate: "session_info_update", title },
      } });
      streaming = true;
      prompt = rpc
        .request<{
          stopReason: string;
          sessionId?: string;
          _meta?: { sessionId?: string; promptId?: string; requestId?: string };
        }>(
          "session/prompt",
          promptParams,
          promptTimeoutMs,
        )
        .then((result) => {
          // A prompt has exactly one response. Validate it before either the
          // event loop or the cancellation path can accept its stop reason.
          if (result.sessionId !== undefined && result.sessionId !== sessionId)
            throw new Error("The agent returned a result for a different session.");
          if (promptId && result._meta) {
            const meta = result._meta;
            if (meta.sessionId !== undefined && meta.sessionId !== sessionId ||
                meta.promptId !== undefined && meta.promptId !== promptId ||
                meta.requestId !== undefined && meta.requestId !== promptId)
              throw new Error("The agent returned a result for a different prompt.");
          }
          return result;
        });
      void prompt.then(
        (result) => {
          ended.abort();
          queue.push({ method: "yomni/completed", params: result });
        },
        (error) => {
          ended.abort();
          queue.fail(error);
        },
      );
      while (true) {
        const message = await queue.take(request.signal).catch(error => {
          // Losing the receipt after a notice must not confirm delivery.
          if (failure && !request.signal.aborted) throw new Error(failure.code);
          throw error;
        });
        const params = message.params ?? {};
        if (message.method !== "yomni/completed" && (
          params.sessionId != null && params.sessionId !== sessionId ||
          promptId && params._meta?.promptId != null && params._meta.promptId !== promptId ||
          params._meta?.isReplay === true || params.update?._meta?.isReplay === true
        )) {
          if (message.id !== undefined) rpc.reject(message.id, "Inactive session or replay");
          continue;
        }
        if (message.id !== undefined && active.aborted) {
          rpc.reject(message.id, "The prompt has already ended");
          continue;
        }
        // Once the parent has a receipt, accept only trailing tool updates
        // for its existing children. Never reopen the turn for new actions.
        if (activity?.children?.waiting) {
          if (children?.accepts?.(message.method ?? "")) {
            activity.observe(message.method ?? "",params);
            yield* children.drain?.() ?? [];
            if (!children.waiting) {
              yield {type:"completed"};
              return;
            }
            continue;
          }
          if (children?.accepts) continue;
          if (message.method !== "session/update" || params.sessionId !== sessionId ||
              params.update?.sessionUpdate !== "tool_call_update") continue;
        }
        if (message.id !== undefined && message.method) {
          const signal = message.requestSignal ? AbortSignal.any([active, message.requestSignal]) : active;
          if (signal.aborted && message.method !== "session/request_permission" &&
              message.method !== "elicitation/create") {
            rpc.reject(message.id, "Request cancelled");
            continue;
          }
          if (client.accepts(message)) {
            // A wait request must not block a subsequent kill request.
            void client.handle(rpc, message, sessionId, movedTo);
            continue;
          }
          let form;
          try {
            const settled = extensions?.settle?.(message.method, params);
            if (settled) {
              rpc.reply(message.id, settled.reply);
              if (settled.text) yield { type: "text-delta", text: settled.text };
              continue;
            }
            // Classify interaction requests before permissions even when the
            // caller cannot ask questions. Full access never chooses an answer.
            form = extensions?.question?.(message.method, params);
            if (!form && this.ports.ask && message.method === "elicitation/create" && params.mode === "form")
              form = acpFormElicitationPresentation(params);
          } catch {
            rpc.reject(message.id, "Unsupported ACP form");
            continue;
          }
          if (form) {
            const { questions } = form.body;
            const reply = await decision(signal, () =>
              this.ports.ask?.("acp:" + JSON.stringify(message.id), questions, signal) ?? Promise.resolve(null));
            if (active.aborted) continue;
            let result;
            try { result = form.reply(signal.aborted ? null : reply ?? null); } catch { result = form.reply(null); }
            rpc.reply(message.id, result);
          } else if (message.method === "session/request_permission") {
            const options: Array<{ optionId: string; kind: string }> =
              params.options ?? [];
            const allowed =
              request.workspaceGuard === "allow" ||
              (await decision(signal, () => this.ports.approve(params.toolCall, { ...request, signal })));
            if (active.aborted) continue;
            const option = options.find(
              (o) => o.kind === (allowed ? "allow_once" : "reject_once"),
            );
            rpc.reply(message.id, {
              outcome: !signal.aborted && option
                ? { outcome: "selected", optionId: option.optionId }
                : { outcome: "cancelled" },
            });
          } else rpc.reject(message.id, "Client capability is not supported");
          continue;
        }
        const report = observeTurn?.(message.method ?? "", params);
        if (report?.failure && !failure) {
          failure = report.failure;
          this.ports.diagnostic?.(failure, request.sessionId);
        }
        if (report?.context) context = report.context;
        const notice = activity?.observe(message.method ?? "", params);
        if (notice) yield notice;
        yield* children?.drain?.() ?? [];
        if (message.method === "session/update") {
          const update = params.update;
          if (update?.sessionUpdate === "usage_update" && params.sessionId === sessionId &&
              Number.isSafeInteger(update.used) && update.used >= 0 &&
              Number.isSafeInteger(update.size) && update.size > 0) {
            // ACP occupancy is a snapshot, not a billable token delta.
            context = {type:"context-usage", phase:"end", inputTokens:update.used, inputBudget:update.size};
            continue;
          }
          if (update?.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
            checkpoint = { ...checkpoint, adapterState: { configOptions: update.configOptions } };
            continue;
          }
          if (update?.sessionUpdate === "session_info_update" &&
              params.sessionId === sessionId && typeof update.title === "string" && update.title.trim()) {
            yield { type: "session-title", title: update.title };
            continue;
          }
          const tool = update ? acpTool(update, this.dialect.toolFormat) : undefined;
          if (tool) {
            const event = activity ? activity.tool(tool, update, params) : tool;
            if (event) yield await toolImages.apply(event, update, request.signal);
            if (childTimer && !activity?.children?.waiting) {
              yield { type: "completed" };
              return;
            }
            continue;
          }
          if (update?.content?.type === "text") {
            if (extensions?.replyNotice && update.sessionUpdate === "agent_message_chunk" &&
                typeof update.content.text === "string") {
              const outcome = extensions.replyNotice(update.content.text);
              if (outcome === "retry") {
                if (!retrying) retry++;
                retrying = true;
                yield { type:"activity-message", kind:"commentary", id:"provider-retry:" + retry,
                  order:retry, done:false, text:(this.dialect.name ?? "CLI") + " ↻" };
                continue;
              }
              retrying = false;
              if (outcome) {
                if (!failure) this.ports.diagnostic?.(outcome, request.sessionId);
                failure ??= outcome;
                continue;
              }
            }
            if (update.sessionUpdate === "agent_message_chunk")
              yield { type: "text-delta", text: update.content.text };
            if (update.sessionUpdate === "agent_thought_chunk")
              yield { type: "thinking-delta", text: update.content.text };
          }
        }
        if (message.method === "yomni/completed") {
          parentEnded = true;
          const waiting = activity?.children?.finish(params.stopReason);
          // A denied permission can also end the prompt with "cancelled",
          // without a user stop. Settle delivery but preserve the interruption.
          if (params.stopReason === "end_turn" || params.stopReason === "cancelled")
            await this.ports.save(request.sessionId, checkpoint);
          if (failure) throw new Error(failure.code);
          if (params.stopReason !== "end_turn")
            throw new Error(`ACP turn ended: ${params.stopReason}`);
          if (context) yield context;
          yield* children?.drain?.() ?? [];
          if (waiting) {
            childTimer = setTimeout(() => queue.fail(new Error("Timed out waiting for CLI child tasks")), promptTimeoutMs);
            continue;
          }
          yield { type: "completed" };
          return;
        }
      }
    } catch (error) {
      const diagnostic = !request.signal.aborted && this.dialect.extensions?.rpcFailure?.(error, sessionId);
      if (!diagnostic) throw error;
      this.ports.diagnostic?.(diagnostic, request.sessionId);
      throw new Error(diagnostic.code);
    } finally {
      ended.abort();
      if (childTimer) clearTimeout(childTimer);
      client.close();
      request.signal.removeEventListener("abort", abort);
      unsubscribe();
      // A notification has no receipt. Only the matching prompt response can
      // confirm cancellation. A timeout or disconnect leaves pending intact.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (closing) await closing;
        if (!parentEnded && request.signal.aborted && prompt && checkpoint) {
          const result = await Promise.race([
            prompt.catch(() => undefined),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => resolve(undefined), 1500);
            }),
          ]);
          if (result?.stopReason === "cancelled")
            await this.ports.save(request.sessionId, checkpoint);
        }
      } finally {
        if (timer) clearTimeout(timer);
        rpc.close();
        await rpc.waitForExit?.();
      }
    }
  }
}
