import { randomUUID } from "node:crypto";
import { isRemotePath } from "@yomni/plugin-sdk/workspace-path";
import { checkNativeHome, claudeHome } from "../native-session-home";
import { ClaudeChannel } from "./claude-channel";
import { claudeQuestionReply } from "./native-questions";
import { ClaudeDispatch } from "./claude-dispatch";
import { ClaudeChildActivity } from "./claude-child-activity";
import type { NativeThreadLease } from "../cli-ownership";
import { claudeContextBudget } from "./claude-reply-model";
import { claudeEditBase, claudeReplacement } from "./claude-edit";
import { ClaudeReplyBoundary } from "./claude-reply-boundary";
import { ClaudeStartup, MissingClaudeSession, claudeChildFrame } from "./claude-startup";
import { claudeToolWait } from "./claude-tool-wait";
import { ClaudeUsageLimits } from "./claude-usage-limits";
import type {
  AgentEvent,
  AgentRuntime,
  ModelRequest,
  StartRunInput,
} from "@yomni/contracts";
import type { RuntimePorts, ThreadBinding } from "../adapter";
import { spawnCli } from "../transport/launch";
import type { ApiCliRoute } from "../api-harness";
import { claudeUsage } from "./usage";
import { claudeToolOrigin, claudeTools } from "./tool-events";
import { harnessAttachments } from "./file-input";
import { harnessTurnInput } from "./session-input";
import {
  claudeHostToolPrefix,
  hostToolServerName,
  hostToolTokenEnv,
} from "./host-tool-gateway";

function apiEnvironment(
  route: ApiCliRoute,
  effort: StartRunInput["selection"]["reasoningEffort"],
): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(?:ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|SUBAGENT_MODEL)|CLAUDECODE$)/i.test(
        key,
      )
    )
      delete env[key];
  }
  return {
    ...env,
    CLAUDE_CONFIG_DIR: route.home,
    ANTHROPIC_BASE_URL: route.baseUrl.replace(/\/v1\/?$/, ""),
    ANTHROPIC_AUTH_TOKEN: route.apiKey,
    ANTHROPIC_MODEL: route.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: route.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: route.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: route.model,
    CLAUDE_CODE_SUBAGENT_MODEL: route.model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ENABLE_TOOL_SEARCH: "false",
    ...(effort === "none" ? { MAX_THINKING_TOKENS: "0" } : {}),
  };
}

function interruptedResult(message: Record<string, unknown>) {
  return message.terminal_reason === "aborted_streaming" ||
    message.terminal_reason === "aborted_tools";
}

async function confirmedStop(channel: ClaudeChannel, dispatch: ClaudeDispatch) {
  // Once the aborted reader has left the queue, drain only the terminal
  // evidence. Never process approvals, tool requests or new output here.
  const deadline = AbortSignal.timeout(1500);
  while (!deadline.aborted) {
    const message = await channel.events.take(deadline);
    if (message.type === "result" && !claudeChildFrame(message)) {
      if (message.session_id === dispatch.sessionId && dispatch.matchesResult(message) &&
          interruptedResult(message)) return message;
      return;
    }
  }
}

/** Claude owns execution; interactive tool permission requests are handled by Yomni. */
export class ClaudeRuntime implements AgentRuntime {
  constructor(
    private readonly executable: string,
    private readonly ports: RuntimePorts,
    private readonly selection: StartRunInput["selection"],
    private readonly spawn = spawnCli,
  ) {}
  async *run(request: ModelRequest): AsyncIterable<AgentEvent> {
    const stored = await this.ports.load(request.sessionId);
    const nativeRoot = isRemotePath(request.workspacePath) || this.ports.apiRoute ? undefined : claudeHome();
    checkNativeHome(stored?.nativeRoot, nativeRoot);
    const fork = stored && claudeReplacement(request, stored, this.ports.historyInputBudget);
    const input = fork?.input ?? harnessTurnInput(request, stored, this.ports.historyInputBudget);
    const lease = nativeRoot ? this.ports.nativeThreads?.open(nativeRoot) : undefined;
    try {
      if (fork) lease?.claim(fork.threadId);
      yield* this.runTurn(request, input, nativeRoot, lease, stored, fork);
    } catch (error) {
      if (!input.binding || input.binding.requireSameThread || !(error instanceof MissingClaudeSession))
        throw error;
      request.signal.throwIfAborted();
      yield* this.runTurn(
        request,
        harnessTurnInput(request, undefined, this.ports.historyInputBudget),
        nativeRoot,
        lease,
        stored,
      );
    } finally {
      lease?.close();
    }
  }

  private async *runTurn(
    request: ModelRequest,
    input: ReturnType<typeof harnessTurnInput>,
    nativeRoot: string | undefined,
    lease: NativeThreadLease | undefined,
    stored?: ThreadBinding,
    fork?: ReturnType<typeof claudeReplacement>,
  ): AsyncIterable<AgentEvent> {
    const { binding } = input;
    let latest: ReturnType<typeof claudeUsage>;
    let latestModel: string | undefined;
    const { images, references } = await harnessAttachments(
      request,
      input.messages,
      this.ports,
    );
    const text =
      ((await this.ports.apiRoute?.history?.text(input, request)) ??
        input.text) + references;
    const threadId = !fork && binding ? binding.threadId : randomUUID();
    lease?.claim(threadId);
    const claudeEdit = claudeEditBase(request, input);
    const hostTools = this.ports.hostTools;
    const args = [
      "--include-partial-messages",
      "--replay-user-messages",
      ...(this.ports.apiRoute ? ["--setting-sources", ""] : []),
      "--model",
      this.selection.model,
      ...(this.selection.cliReasoning
        ? ["--effort", this.selection.cliReasoning]
        : []),
      !fork && binding ? `--resume=${threadId}` : `--session-id=${threadId}`,
    ];
    if (fork) args.push("--fork-session", `--resume=${fork.threadId}`, `--resume-session-at=${fork.entryId}`);
    let env = this.ports.apiRoute
      ? apiEnvironment(this.ports.apiRoute, this.selection.reasoningEffort)
      : undefined;
    if (hostTools) {
      args.push(
        "--mcp-config",
        JSON.stringify({
          mcpServers: {
            [hostToolServerName]: {
              type: "http",
              url: hostTools.url,
              headers: { Authorization: "Bearer ${" + hostToolTokenEnv + "}" },
            },
          },
        }),
        "--allowedTools",
        `${claudeHostToolPrefix}*`,
      );
      env = { ...(env ?? process.env), [hostToolTokenEnv]: hostTools.token };
    }
    const dispatch = new ClaudeDispatch(threadId, randomUUID());
    const startup = new ClaudeStartup(threadId, !!binding, fork?.entryId, fork?.threadId);
    const limits = new ClaudeUsageLimits();
    const wait = claudeToolWait(request, threadId, this.ports);
    const channel = new ClaudeChannel(
      this.executable,
      args,
      request.workspacePath,
      this.spawn,
      env,
      message => {
        startup.observe(message);
        dispatch.observe(message);
        if (startup.sent) wait?.observe(message);
      },
    );
    const gatewayCalls = new Set<string>();
    const isGatewayTool = (name?: string) =>
      !!hostTools && !!name?.startsWith(claudeHostToolPrefix);
    const streamed = { text: "", thinking: "" };
    const children = new ClaudeChildActivity();
    const boundary = new ClaudeReplyBoundary(threadId);
    const checkpoint = {
      ...(nativeRoot && { nativeRoot }),
      threadId,
      ...input.checkpoint,
      ...(claudeEdit ? { claudeEdit } : {}),
      ...(binding?.requireSameThread ? { requireSameThread: true as const } : {}),
    };
    const pending = { ...checkpoint, pending: true };
    let sent = false;
    let stop: ReturnType<ClaudeDispatch["interrupt"]> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      if (!sent) return channel.close();
      watchdog = setTimeout(() => channel.close(), 1500);
      stop = dispatch.interrupt(channel).catch(() => "unknown" as const);
    };
    request.signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      () => channel.close(new Error("Claude CLI run timed out")),
      30 * 60_000,
    );
    try {
      request.signal.throwIfAborted();
      try {
        await channel.initialize();
        if (startup.error) throw startup.error;
      } catch (error) {
        if (
          binding &&
          error instanceof Error &&
          startup.missingReason(error.message)
        )
          throw new MissingClaudeSession(error.message);
        throw error;
      }
      request.signal.throwIfAborted();
      try {
        await this.ports.save(request.sessionId, pending);
        request.signal.throwIfAborted();
        if (startup.error) throw startup.error;
        if (!channel.writable) throw new Error("Claude disconnected before sending. Retry this message.");
        if (nativeRoot) checkNativeHome(nativeRoot, claudeHome());
      } catch (error) {
        await this.ports.restoreUnsent?.(request.sessionId, pending, stored);
        throw error;
      }
      startup.sent = true;
      sent = true;
      channel.send({
        type: "user",
        uuid: dispatch.uuid,
        session_id: threadId,
        message: {
          role: "user",
          content: images.length
            ? [
                { type: "text", text },
                ...images.map((image) => ({
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: image.mimeType,
                    data: image.data,
                  },
                })),
              ]
            : text,
        },
        parent_tool_use_id: null,
      });
      while (true) {
        const message = await channel.events.take(request.signal);
        if (startup.error) throw startup.error;
        const child = claudeChildFrame(message);
        if (message.type === "rate_limit_event") {
          if (!child && (!message.session_id || message.session_id === threadId)) limits.observe(message);
          continue;
        }
        if (message.type === "assistant" && (message.error || message.api_error)) {
          // Synthetic provider errors are not assistant replies. Wait for
          // the matching terminal receipt before classifying a failed turn.
          if (!child && (!message.session_id || message.session_id === threadId)) limits.assistant(message);
          continue;
        }
        if (message.type === "system" && message.subtype === "session_title_changed" &&
            !child && message.session_id === threadId &&
            typeof message.title === "string" && message.title.trim()) {
          yield { type: "session-title", title: message.title };
          continue;
        }
        if (message.type === "control_request") {
          if (message.request?.subtype === "can_use_tool") {
            if (message.request.tool_name === "AskUserQuestion") {
              const response = await claudeQuestionReply(message.request, message.request_id, this.ports.ask);
              request.signal.throwIfAborted();
              channel.reply(message.request_id, response);
              continue;
            }
            const allowed =
              isGatewayTool(message.request.tool_name) ||
              request.workspaceGuard === "allow" ||
              (await this.ports.approve(message.request, request));
            request.signal.throwIfAborted();
            channel.reply(
              message.request_id,
              allowed
                ? { behavior: "allow", updatedInput: message.request.input }
                : { behavior: "deny", message: "Declined by user" },
            );
          } else channel.reject(message.request_id);
          continue;
        }
        for (const tool of claudeTools(message)) {
          if (tool.status === "running" && isGatewayTool(tool.name))
            gatewayCalls.add(tool.id);
          if (gatewayCalls.has(tool.id)) continue;
          yield tool;
        }
        if (message.type === "stream_event") {
          const stream = message.event;
          if (!child) boundary.observeStream(message.session_id, stream);
          if (
            stream?.type === "content_block_start" &&
            stream.content_block?.type === "tool_use" &&
            stream.content_block.id
          ) {
            if (isGatewayTool(stream.content_block.name))
              gatewayCalls.add(stream.content_block.id);
            else
              yield {
                type: "external-tool",
                id: stream.content_block.id,
                name: stream.content_block.name ?? "tool",
                executionOrigin: claudeToolOrigin(stream.content_block.name),
                status: "running",
              };
          }
          if (child) {
            yield* children.observe(message);
            continue;
          }
          const delta = stream?.delta;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            streamed.text += delta.text;
            yield { type: "text-delta", text: delta.text };
          }
          if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
            streamed.thinking += delta.thinking;
            yield { type: "thinking-delta", text: delta.thinking };
          }
        }
        if (message.type === "assistant") {
          if (child) {
            yield* children.observe(message);
            continue;
          }
          boundary.assistant(message);
          const model = typeof message.message?.model === "string" ? message.message.model.trim() : "";
          const usage = claudeUsage(message.message?.usage);
          if (model !== "<synthetic>" && (model || usage)) {
            latest = usage;
            latestModel = model || undefined;
          }
          const snapshot = { text: "", thinking: "" };
          for (const block of message.message?.content ?? []) {
            const kind: unknown = block.type;
            if (kind !== "text" && kind !== "thinking") continue;
            const text = block[kind];
            if (typeof text !== "string") continue;
            if (streamed[kind]) snapshot[kind] += text;
            else yield { type: `${kind}-delta`, text };
          }
          for (const kind of ["text", "thinking"] as const) {
            const prefix = streamed[kind];
            streamed[kind] = "";
            // A snapshot can include a tail that never arrived as deltas. The
            // append-only stream can reconcile it only when the prefix matches.
            if (prefix && snapshot[kind].startsWith(prefix)) {
              const text = snapshot[kind].slice(prefix.length);
              if (text) yield { type: `${kind}-delta`, text };
            }
          }
        }
        if (message.type === "result") {
          if (child) {
            yield* children.observe(message);
            continue;
          }
          sent = false;
          if (!dispatch.matchesResult(message))
            throw new Error("Claude returned a result for a different input. Check the last turn before retrying.");
          if (interruptedResult(message))
            throw new Error("Claude interrupted this turn before completion.");
          if (message.is_error || message.subtype !== "success") {
            const failure = (!message.session_id || message.session_id === threadId) && limits.failure(message);
            if (failure) {
              this.ports.diagnostic?.(failure, request.sessionId);
              // The CLI persisted the rejected prompt. Keep its checkpoint
              // for deduplication and an explicit edit, never resend it here.
              if (dispatch.confirmedRejection(message, input.current))
                await this.ports.save(request.sessionId, checkpoint);
              yield* children.finishAll();
              throw new Error(failure.code);
            }
            if (binding && !dispatch.hasTurnEvidence && startup.missingResult(message))
              throw new MissingClaudeSession(
                "Claude CLI session no longer exists",
              );
            yield* children.finishAll();
            throw new Error(
              "Claude CLI did not complete the turn successfully",
            );
          }
          if (binding && (fork || message.session_id !== undefined) && message.session_id !== threadId)
            throw new Error("Claude returned a different session while resuming.");
          const entryId = message.session_id === threadId
            ? await boundary.resolve(nativeRoot ?? this.ports.apiRoute?.home, request.workspacePath, dispatch.uuid)
            : undefined;
          await this.ports.save(request.sessionId, {
            ...checkpoint,
            threadId: message.session_id ?? threadId,
            ...(entryId && { claudeEntryId: entryId }),
          });
          // A consumer may stop reading at the next yield. Commit first.
          yield* children.finishAll();
          const usage = claudeUsage(message.usage);
          // The result is cumulative. Use only the latest assistant request for occupancy.
          const budget = claudeContextBudget(message.modelUsage, latestModel ?? this.selection.model);
          if (latest && budget)
            yield {
              type: "context-usage", phase: "end",
              inputTokens: latest.inputTokens, inputBudget: budget, usage: latest,
            };
          yield { type: "completed", ...(usage ? { usage } : {}) };
          return;
        }
      }
    } finally {
      wait?.cancel();
      clearTimeout(timer);
      request.signal.removeEventListener("abort", abort);
      try {
        const outcome = await stop;
        if (!startup.error && outcome === "withdrawn" && dispatch.canRestore)
          await this.ports.restoreUnsent?.(request.sessionId, pending, stored);
        if (!startup.error && outcome === "accepted") {
          const result = await confirmedStop(channel, dispatch).catch(() => undefined);
          if (result && dispatch.droppedBeforeExecution(result, input.current))
            await this.ports.restoreUnsent?.(request.sessionId, pending, stored);
          else if (result) await this.ports.save(request.sessionId, checkpoint);
        }
      } finally {
        if (watchdog) clearTimeout(watchdog);
        channel.close();
        await channel.waitForExit();
      }
    }
  }
}
