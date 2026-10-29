import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ModelSelection,
  ConversationExecutorCatalog,
} from "@anypal/contracts";
import type {
  ChannelAccount,
  ChannelAdapter,
  ChannelAdapterFactory,
  ChannelAttachment,
  ChannelKind,
  ChannelMessage,
  ChannelReply,
  ChannelSetupRequest,
  ChannelSetupResult,
  ConnectionState,
} from "./types";
import { ChannelStore, messageKey, routeKey, type ChannelRoute } from "./store";

export interface ChannelInteraction {
  id: string;
  kind: "approval" | "confirm" | "prompt";
  title: string;
  description?: string;
  choices?: { id: string; title: string }[];
  multiple?: boolean;
}
export interface ChannelRunSnapshot {
  runId?: string;
  status: "running" | "completed" | "error" | "cancelled" | "idle";
  text: string;
  thinking?: string;
  toolHints?: string[];
  attachments?: ChannelAttachment[];
  interactions?: ChannelInteraction[];
}
export interface ChannelRuntimePorts {
  projectSignal?(projectId: string): AbortSignal;
  projects(): Promise<{ id: string; name: string }[]>;
  models(projectId: string): Promise<
    {
      profileId: string;
      name: string;
      models: string[];
      efforts?: Record<string, ModelSelection["reasoningEffort"][]>;
    }[]
  >;
  executors?(projectId: string): Promise<ConversationExecutorCatalog["items"]>;
  create(projectId: string, title: string): Promise<string>;
  start(
    account: ChannelAccount,
    sessionId: string,
    text: string,
    attachments: ChannelAttachment[],
    idempotencyKey: string,
  ): Promise<{ runId: string }>;
  snapshot(
    projectId: string,
    sessionId: string,
    runId?: string,
  ): Promise<ChannelRunSnapshot>;
  stop(projectId: string, sessionId: string, runId?: string): Promise<void>;
  respond(
    projectId: string,
    sessionId: string,
    id: string,
    value: boolean | string | null,
    runId?: string,
  ): Promise<void>;
}
export interface ChannelRuntimeStatus {
  state: ConnectionState;
  updatedAt: number;
  reason?: string;
}
interface LiveAccount {
  adapter: ChannelAdapter;
  controller: AbortController;
  account: ChannelAccount;
}
interface PendingInteraction {
  code: string;
  key: string;
  senderId: string;
  route: ChannelRoute;
  interaction: ChannelInteraction;
}
export class ChannelRuntime {
  private live = new Map<string, LiveAccount>();
  private states = new Map<string, ChannelRuntimeStatus>();
  private queues = new Map<string, Promise<void>>();
  private running = new Map<string, AbortController>();
  private pending = new Map<string, PendingInteraction>();
  private generations = new Map<string, number>();
  private groupHistory = new Map<
    string,
    { sender: string; text: string; at: number }[]
  >();
  private setupFlows = new Map<string, LiveAccount>();
  private locale = "en";
  constructor(
    readonly store: ChannelStore,
    readonly ports: ChannelRuntimePorts,
    private factories: Record<ChannelKind, ChannelAdapterFactory>,
    private signal: AbortSignal,
    private changed: () => void = () => {},
  ) {}
  setLocale(locale: string): void {
    this.locale = locale;
  }
  private t(en: string, zh: string): string {
    return this.locale.startsWith("zh") ? zh : en;
  }
  statuses(): Record<string, ChannelRuntimeStatus> {
    return Object.fromEntries(this.states);
  }
  private state(id: string, state: ConnectionState, reason?: string): void {
    this.states.set(id, { state, reason, updatedAt: Date.now() });
    this.changed();
  }
  async initialize(): Promise<void> {
    for (const account of await this.store.accounts()) {
      if (!account.enabled) continue;
      try {
        await this.connect(account);
      } catch (error) {
        console.warn("Channel initialization failed", account.kind, error);
        this.state(account.id, "error", "connection");
      }
    }
  }
  async connect(account: ChannelAccount): Promise<void> {
    await this.disconnect(account.id);
    if (!account.enabled || this.signal.aborted) {
      this.state(account.id, "disabled");
      return;
    }
    const live = this.createAdapter(account);
    this.live.set(account.id, live);
    this.state(account.id, "connecting");
    // A connection may own a long-lived polling loop; activation must not await it.
    void live.adapter.start().catch((error) => {
      if (!live.controller.signal.aborted) {
        console.warn("Channel connection failed", account.kind, error);
        this.state(account.id, "error", "connection");
      }
    });
  }
  private createAdapter(account: ChannelAccount): LiveAccount {
    const controller = new AbortController();
    const lifetime = AbortSignal.any([
      this.signal,
      this.ports.projectSignal?.(account.projectId) ?? this.signal,
    ]);
    const stop = () => controller.abort(lifetime.reason);
    if (lifetime.aborted) stop();
    else
      lifetime.addEventListener("abort", stop, {
        once: true,
        signal: controller.signal,
      });
    const adapter = this.factories[account.kind](account, {
      signal: controller.signal,
      receive: (message) => this.receive(account, message, controller),
      control: (message, action) =>
        this.control(
          account,
          message,
          routeKey(account.id, message),
          action === "reset" ? "reset" : "stop",
        ),
      status: (state, reason) => {
        if (!controller.signal.aborted)
          this.state(account.id, state, reason ? "connection" : undefined);
      },
    });
    controller.signal.addEventListener(
      "abort",
      () => {
        void adapter
          .stop()
          .catch((error) => console.warn("Channel cleanup failed", error));
      },
      { once: true },
    );
    return { account, adapter, controller };
  }
  async disconnect(id: string): Promise<void> {
    const current = this.live.get(id);
    this.live.delete(id);
    if (current) {
      current.controller.abort();
      await current.adapter.stop();
    }
    for (const route of await this.store.routes())
      if (current && route.accountId === id) {
        this.generations.set(
          route.key,
          (this.generations.get(route.key) ?? 0) + 1,
        );
        this.running.get(route.key)?.abort();
        if (route.activeRunId)
          await this.ports
            .stop(route.projectId, route.sessionId, route.activeRunId)
            .catch((error) => console.warn("Channel run stop failed", error));
      }
    this.state(id, "disabled");
  }
  async shutdown(): Promise<void> {
    for (const live of this.setupFlows.values()) {
      live.controller.abort();
      await live.adapter.stop().catch(() => {});
    }
    this.setupFlows.clear();
    await Promise.all([...this.live.keys()].map((id) => this.disconnect(id)));
    await Promise.allSettled(this.queues.values());
  }
  async probe(account: ChannelAccount): Promise<void> {
    const live = this.createAdapter(account);
    try {
      await live.adapter.probe();
    } finally {
      live.controller.abort();
      await live.adapter.stop();
    }
  }
  async setup(
    account: ChannelAccount,
    request: ChannelSetupRequest,
  ): Promise<ChannelSetupResult> {
    const key = account.id || `setup:${account.kind}`;
    if (request.action === "begin") {
      const previous = this.setupFlows.get(key);
      if (previous) {
        previous.controller.abort();
        await previous.adapter.stop();
      }
      this.setupFlows.set(key, this.createAdapter(account));
    }
    const live = this.setupFlows.get(key);
    if (!live?.adapter.setup) throw new Error("Channel setup is unavailable");
    const result = await live.adapter.setup(request);
    if (this.setupFlows.get(key) !== live || live.controller.signal.aborted)
      return { status: "cancelled" };
    if (
      result.status === "cancelled" ||
      result.status === "expired" ||
      result.status === "success"
    ) {
      this.setupFlows.delete(key);
      live.controller.abort();
      await live.adapter.stop();
    }
    return result;
  }
  async receive(
    account: ChannelAccount,
    message: ChannelMessage,
    originController = this.live.get(account.id)?.controller,
  ): Promise<void> {
    if (
      !account.enabled ||
      this.signal.aborted ||
      !message.id ||
      !message.conversationId
    )
      return;
    if (
      !originController ||
      originController.signal.aborted ||
      this.live.get(account.id)?.controller !== originController
    )
      return;
    const id = messageKey(account.id, message);
    if (!(await this.store.claim(id))) return;
    if (originController.signal.aborted) {
      await this.store.complete(id, true);
      return;
    }
    const key = routeKey(account.id, message);
    let inbound = message;
    if (message.group) {
      const configured = account.fields.group_context;
      const policy =
        configured && typeof configured === "object"
          ? (configured as Record<string, unknown>)
          : {};
      const overrides =
        policy.groups && typeof policy.groups === "object"
          ? (policy.groups as Record<string, Record<string, unknown>>)[
              message.conversationId
            ]
          : undefined;
      const group = {
        enabled: true,
        visibility: "auto",
        activation: "mention",
        history: "recent",
        history_limit: 10,
        history_ttl_seconds: 300,
        clear_after_reply: true,
        ...policy,
        ...overrides,
      };
      if (account.kind === "qq") {
        const now = Date.now(),
          ttl = Math.max(0, Number(group.history_ttl_seconds)) * 1000;
        const history = (this.groupHistory.get(key) ?? []).filter(
          (item) => !ttl || now - item.at < ttl,
        );
        const activate =
          message.mentioned ||
          (group.enabled &&
            group.visibility === "all" &&
            group.activation === "always");
        const limit = Math.max(0, Number(group.history_limit));
        const context =
          group.enabled &&
          limit > 0 &&
          group.visibility !== "mention_only" &&
          group.history !== "none"
            ? history.slice(-limit)
            : [];
        if (message.text)
          history.push({
            sender: message.senderName || this.t("Member", "群成员"),
            text: message.text,
            at: now,
          });
        this.groupHistory.set(
          key,
          history.slice(
            -Math.max(1, Math.min(50, Number(group.history_limit) || 10)),
          ),
        );
        if (!activate) {
          await this.store.complete(id);
          return;
        }
        if (context.length)
          inbound = {
            ...message,
            text: `${this.t("Recent group messages:", "近期群聊消息：")}\n${context.map((item) => `${item.sender}: ${item.text}`).join("\n")}\n\n${message.text}`,
          };
      } else if (
        !message.mentioned &&
        account.fields.group_activation !== "always"
      ) {
        await this.store.complete(id);
        return;
      }
    }
    const command = message.text
      .trim()
      .match(
        /^\/(help|status|stop|reset|new|approve|deny|answer)(?:\s+([\s\S]*))?$/i,
      );
    if (command) {
      try {
        await this.command(
          account,
          message,
          key,
          command[1]!.toLowerCase(),
          command[2] ?? "",
        );
        await this.store.complete(id);
      } catch (error) {
        await this.store.complete(id, true);
        console.warn("Channel command failed", error);
        await this.send(
          account.id,
          message,
          this.t(
            "The action could not finish. Check PAL and try again.",
            "操作未完成，请在 PAL 中检查后重试。",
          ),
        );
      }
      return;
    }
    const previous = this.queues.get(key) ?? Promise.resolve();
    const generation = this.generations.get(key) ?? 0;
    const next = previous
      .catch(() => {})
      .then(async () => {
        if (
          this.signal.aborted ||
          originController.signal.aborted ||
          this.live.get(account.id)?.controller !== originController ||
          generation !== (this.generations.get(key) ?? 0)
        ) {
          await this.store.complete(id, true);
          return;
        }
        try {
          await this.run(account, inbound, key, id, originController.signal);
          await this.store.complete(id);
          if (
            account.kind === "qq" &&
            (
              account.fields.group_context as
                | Record<string, unknown>
                | undefined
            )?.clear_after_reply !== false
          )
            this.groupHistory.delete(key);
        } catch (error) {
          await this.store.complete(id, true);
          if (!this.signal.aborted && !originController.signal.aborted) {
            console.warn("Channel message failed", account.kind, error);
            await this.send(
              account.id,
              message,
              this.t(
                "The reply could not finish. Check this conversation in PAL before sending again.",
                "回复未完成，请先在 PAL 中检查此对话，再重新发送。",
              ),
            );
          }
        }
      });
    this.queues.set(key, next);
    void next
      .finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      })
      .catch(() => {});
  }
  async drain(): Promise<void> {
    await Promise.allSettled(this.queues.values());
  }
  private async send(
    id: string,
    message: ChannelMessage,
    text: string,
    extra: Partial<ChannelReply> = {},
  ): Promise<void> {
    await this.live
      .get(id)
      ?.adapter.send(message, { text, final: true, ...extra });
  }
  private async control(
    account: ChannelAccount,
    message: ChannelMessage,
    key: string,
    command: "stop" | "reset" | "new",
  ): Promise<void> {
    const route = await this.store.route(account.id, message);
    if (command !== "stop")
      this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.running.get(key)?.abort();
    try {
      if (route)
        await this.ports.stop(
          route.projectId,
          route.sessionId,
          route.activeRunId,
        );
    } catch (error) {
      if (command === "stop") throw error;
      // Resetting a stale/deleted conversation must remain available even when
      // there is no longer a caller-owned run for the host to stop.
      console.warn("Previous channel conversation could not be stopped", error);
    } finally {
      if (command !== "stop") {
        this.running.delete(key);
        for (const [code, request] of this.pending)
          if (request.key === key) this.pending.delete(code);
        this.groupHistory.delete(key);
        await this.store.resetRoute(key);
      }
    }
    if (command === "stop")
      for (const [code, request] of this.pending)
        if (request.key === key) this.pending.delete(code);
  }
  private async command(
    account: ChannelAccount,
    message: ChannelMessage,
    key: string,
    command: string,
    argument: string,
  ): Promise<void> {
    const route = await this.store.route(account.id, message);
    if (command === "help")
      return this.send(
        account.id,
        message,
        this.t(
          "/status: current run\n/stop: stop the run\n/new or /reset: start a new conversation\n/approve CODE [choice]: approve a request\n/deny CODE: reject a request\n/answer CODE text: answer a question",
          "/status：查看运行\n/stop：停止运行\n/new 或 /reset：开始新对话\n/approve 编号 [选项]：批准请求\n/deny 编号：拒绝请求\n/answer 编号 内容：回答问题",
        ),
      );
    if (command === "status") {
      const state = route
        ? await this.ports.snapshot(
            route.projectId,
            route.sessionId,
            route.activeRunId,
          )
        : undefined;
      return this.send(
        account.id,
        message,
        state?.status === "running"
          ? this.t(
              "Working. Use /stop to stop this run.",
              "正在处理，可用 /stop 停止。",
            )
          : this.t("Ready for your next message.", "可以发送下一条消息。"),
      );
    }
    if (command === "stop" || command === "reset" || command === "new") {
      await this.control(account, message, key, command);
      return this.send(
        account.id,
        message,
        command === "stop"
          ? this.t("Stopped.", "已停止。")
          : this.t(
              "The next message will start a new conversation.",
              "下一条消息将开始新对话。",
            ),
      );
    }
    const [code, ...answer] = argument.trim().split(/\s+/);
    const request = code ? this.pending.get(code) : undefined;
    if (
      !request ||
      request.key !== key ||
      request.senderId !== message.senderId
    )
      return this.send(
        account.id,
        message,
        this.t(
          "This request has expired or belongs to another sender. Check PAL for pending requests.",
          "请求已失效或属于其他发送者，请在 PAL 中查看待处理请求。",
        ),
      );
    let value: string | boolean | null = command === "deny" ? false : true;
    if (command === "answer") {
      const text = answer.join(" ");
      const numbers = text.split(/[,\s]+/).filter(Boolean);
      if (
        request.interaction.choices?.length &&
        numbers.length &&
        numbers.every((item) => /^\d+$/.test(item))
      ) {
        const choices = numbers.map(
          (item) => request.interaction.choices![Number(item) - 1],
        );
        if (
          choices.some((item) => !item) ||
          (!request.interaction.multiple && choices.length > 1)
        )
          return this.send(
            account.id,
            message,
            this.t(
              "Choose the numbered options shown in the request.",
              "请选择请求中列出的选项编号。",
            ),
          );
        value = choices.map((item) => item!.id).join(",");
      } else value = text;
    } else if (command === "approve" && request.interaction.choices?.length) {
      const choice = request.interaction.choices[Number(answer[0] ?? "1") - 1];
      if (!choice)
        return this.send(
          account.id,
          message,
          this.t(
            "Choose one of the numbered options.",
            "请使用列出的选项编号。",
          ),
        );
      value = choice.id;
    }
    await this.ports.respond(
      request.route.projectId,
      request.route.sessionId,
      request.interaction.id,
      value,
      request.route.activeRunId,
    );
    this.pending.delete(code!);
    await this.send(
      account.id,
      message,
      this.t("Response sent.", "已提交回应。"),
    );
  }
  private async run(
    account: ChannelAccount,
    message: ChannelMessage,
    key: string,
    idempotencyKey: string,
    originSignal: AbortSignal,
  ): Promise<void> {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      this.signal,
      controller.signal,
      originSignal,
    ]);
    this.running.set(key, controller);
    let route: ChannelRoute | undefined;
    let startedRunId: string | undefined;
    try {
      route = await this.store.route(account.id, message);
      signal.throwIfAborted();
      if (!route) {
        const sessionId = await this.ports.create(
          account.projectId,
          `${account.name}: ${message.senderName || account.name}`,
        );
        signal.throwIfAborted();
        route = {
          key,
          accountId: account.id,
          conversationId: message.conversationId,
          threadId: message.threadId,
          projectId: account.projectId,
          sessionId,
          updatedAt: Date.now(),
        };
        await this.store.saveRoute(route);
        signal.throwIfAborted();
      }
      const attachments = await Promise.all(
        (message.attachments ?? []).map(async (attachment) => {
          if (attachment.data || !attachment.url) return attachment;
          const response = await fetch(attachment.url, { signal });
          if (!response.ok) throw new Error("Attachment download failed");
          return {
            ...attachment,
            data: new Uint8Array(await response.arrayBuffer()),
            mimeType:
              attachment.mimeType ??
              response.headers.get("content-type") ??
              undefined,
          };
        }),
      );
      signal.throwIfAborted();
      const result = await this.ports.start(
        account,
        route.sessionId,
        message.text,
        attachments,
        idempotencyKey,
      );
      startedRunId = result.runId;
      if (signal.aborted) {
        await this.ports.stop(route.projectId, route.sessionId, result.runId);
        return;
      }
      route.activeRunId = result.runId;
      route.updatedAt = Date.now();
      await this.store.saveRoute(route);
      let last = "",
        sentAt = 0;
      const announced = new Set<string>();
      for (;;) {
        signal.throwIfAborted();
        const snapshot = await this.ports.snapshot(
          route.projectId,
          route.sessionId,
          result.runId,
        );
        signal.throwIfAborted();
        if (snapshot.runId && snapshot.runId !== result.runId)
          throw new Error("Conversation run changed");
        for (const interaction of snapshot.interactions ?? []) {
          if (announced.has(interaction.id)) continue;
          announced.add(interaction.id);
          const code = randomUUID().slice(0, 6);
          this.pending.set(code, {
            code,
            key,
            senderId: message.senderId,
            route,
            interaction,
          });
          const options = interaction.choices
            ?.map((choice, i) => `${i + 1}. ${choice.title}`)
            .join("\n");
          const action =
            interaction.kind === "prompt" || interaction.multiple
              ? `/answer ${code} ${interaction.multiple ? "1,2" : this.t("your answer", "回答内容")}`
              : `/approve ${code}${options ? " 1" : ""} ${this.t("or", "或")} /deny ${code}`;
          await this.send(
            account.id,
            message,
            [interaction.title, interaction.description, options, action]
              .filter(Boolean)
              .join("\n"),
          );
        }
        const final = snapshot.status !== "running";
        const text = [
          account.showThinking ? snapshot.thinking : undefined,
          account.showToolHints ? snapshot.toolHints?.join("\n") : undefined,
          snapshot.text,
        ]
          .filter(Boolean)
          .join("\n\n");
        if (
          final ||
          (account.responseMode === "stream" &&
            text !== last &&
            Date.now() - sentAt > 750)
        ) {
          const fallback =
            snapshot.status === "error"
              ? this.t(
                  "The run failed. Open this conversation in PAL to review it.",
                  "运行失败，请在 PAL 中打开此对话查看。",
                )
              : snapshot.status === "cancelled"
                ? this.t("Stopped.", "已停止。")
                : this.t("Done.", "已完成。");
          await this.send(
            account.id,
            message,
            text || (final ? fallback : ""),
            {
              key: result.runId,
              final,
              ...(final ? { attachments: snapshot.attachments } : {}),
            },
          );
          last = text;
          sentAt = Date.now();
        }
        if (final) {
          route.lastOutcome = snapshot.status;
          break;
        }
        await delay(500, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) throw error;
      if (route && startedRunId)
        await this.ports
          .stop(route.projectId, route.sessionId, startedRunId)
          .catch((cause) =>
            console.warn("Channel run cancellation failed", cause),
          );
    } finally {
      if (this.running.get(key) === controller) this.running.delete(key);
      for (const [code, request] of this.pending)
        if (request.key === key) this.pending.delete(code);
      // A reset may have removed the route while the previous run was stopping.
      if (
        route &&
        (await this.store.route(account.id, message))?.sessionId ===
          route.sessionId
      ) {
        delete route.activeRunId;
        route.updatedAt = Date.now();
        await this.store.saveRoute(route);
      }
      this.changed();
    }
  }
}
