import { agentSupportContributions } from "@yomni/plugin-sdk/agent-support-provider";
import { toolProviderContributions } from "@yomni/plugin-sdk/tool-provider";
import type { PluginContext } from "@yomni/contracts/plugin";
import type { AgentPluginCapabilities } from "@yomni/plugin-sdk/agent";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import type { PluginModule, ToolDefinition } from "@yomni/contracts";
import manifest from "../yomni-manifest.json";
import { EngineRuntime } from "./engine.ts";
import { Memory } from "./memory.ts";
import { Store } from "./store.ts";
import { BackgroundModelsClient } from "@yomni/plugin-sdk/background-models";
import { transferPageSize, type MemoryConfig, type MemoryRow, type MemoryView } from "./types.ts";
import type { ProjectSnapshot } from "@yomni/contracts/projects";
import { MemoryTransfer } from "./transfer.ts";

type DomainPluginContext = PluginContext &
  AgentPluginCapabilities &
  DesktopPluginCapabilities;

let cleanup: (() => Promise<void>) | undefined;
export const deactivate = async () => {
  await cleanup?.();
  cleanup = undefined;
};

const activateContributions: PluginModule<DomainPluginContext>["activate"] =
  async (host) => {
    const store = new Store(host.storagePath);
    const models = new BackgroundModelsClient(
      {
        get catalog() {
          return host.services?.backgroundCatalog;
        },
        get workers() {
          return host.services?.backgroundWorkers;
        },
      },
      { signal: host.signal },
    );
    await store.load();
    const changed = () => host.invalidateUi?.();
    const runtime = new EngineRuntime(host.storagePath, changed);
    const memory = new Memory(store, () => runtime.engine, changed);
    const transfer = new MemoryTransfer(
      store,
      () => runtime.engine,
      async (signal) => {
        const catalog = host.services?.projects;
        if (!catalog) throw new Error("Project catalog unavailable");
        const snapshot = (await catalog.call("list", {}, { signal })) as ProjectSnapshot;
        return snapshot.items.map(({ id, name }) => ({ id, name }));
      },
      (project, document) => memory.visible(project, document),
    );
    const transferScope = (project: string, session?: string) => JSON.stringify([project, session]);
    const loadedAt = new Map<string, number>();
    const states = new Map<
      string,
      {
        query: string;
        offset: number;
        rows: MemoryRow[];
        total: number;
        notice: string;
        source?: NonNullable<MemoryView["source"]>;
      }
    >();
    const state = (project: string) => {
      if (!states.has(project))
        states.set(project, {
          query: "",
          offset: 0,
          rows: [],
          total: 0,
          notice: "",
        });
      return states.get(project)!;
    };
    let connecting = false;
    let reconnectRequested = false;
    const connect = async () => {
      if (!store.config.configured || host.signal.aborted) return;
      if (connecting) {
        reconnectRequested = true;
        return;
      }
      connecting = true;
      let lease:
        | Awaited<ReturnType<BackgroundModelsClient["lease"]>>
        | undefined;
      try {
        lease =
          store.config.mode === "local" && store.config.provider === "yomni"
            ? await models.lease(store.config.modelId)
            : undefined;
        if (
          store.config.mode === "local" &&
          store.config.provider === "yomni" &&
          !lease
        )
          throw new Error("Host model service unavailable");
        const key = lease
          ? undefined
          : await host.localData?.getSecret(`engine-key-${store.config.mode}`);
        await runtime.start(store.config, key, lease);
        lease = undefined;
        if (host.signal.aborted) await runtime.stop();
      } catch {
        await lease?.release();
        runtime.status = "无法读取连接配置，请重新保存后连接";
        changed();
      } finally {
        connecting = false;
        if (reconnectRequested && !host.signal.aborted) {
          reconnectRequested = false;
          await runtime.stop();
          void connect();
        }
      }
    };
    let ticking = false;
    const tick = async () => {
      if (ticking || host.signal.aborted) return;
      ticking = true;
      try {
        await memory.tick(host.signal);
      } catch {
        console.warn("Memory queue could not persist; it will retry");
      } finally {
        ticking = false;
      }
    };
    const timer = setInterval(() => {
      void tick();
    }, 2_000);
    timer.unref();
    cleanup = async () => {
      clearInterval(timer);
      await runtime.stop();
    };
    host.signal.addEventListener(
      "abort",
      () => {
        void cleanup?.();
      },
      { once: true },
    );
    void connect();

    const search = async (
      input: unknown,
      project: string | undefined,
      signal: AbortSignal,
    ) => {
      if (!project) return { status: "unavailable", message: "请先打开项目" };
      const query = (input as { query?: unknown })?.query;
      if (typeof query !== "string" || !query.trim() || query.length > 4_000)
        throw new Error("Invalid query");
      if (!runtime.engine)
        return { status: "unavailable", message: "请在记忆面板配置并连接服务" };
      try {
        const rows = await runtime.engine.recall(
          project,
          query,
          AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        );
        return {
          status: "ok",
          memories: rows.filter((row) => memory.visible(project, row.document)),
          guidance: "历史资料可能过时，当前用户说明优先。",
        };
      } catch {
        return { status: "unavailable", message: "记忆检索未完成，请稍后重试" };
      }
    };
    const refresh = async (project: string, signal: AbortSignal) => {
      const view = state(project);
      if (!runtime.engine) return;
      try {
        if (view.query) {
          view.rows = await runtime.engine.recall(project, view.query, signal);
          view.total = view.rows.length;
        } else {
          const result = await runtime.engine.list(
            project,
            view.offset,
            signal,
          );
          view.rows = result.rows;
          view.total = result.total;
        }
        view.rows = view.rows.filter((row) =>
          memory.visible(project, row.document),
        );
        view.notice = "";
        loadedAt.set(project, Date.now());
      } catch {
        view.notice = "暂时无法读取记忆，请检查连接后重试。";
      }
    };

    return {
      runCompleted: async (event) => {
        await memory.observe(event);
        void tick();
      },
      sessionDeleted: async (event) => {
        if (event.forgetDerivedData && event.projectId)
          await memory.forgetSession(event.projectId, event.sessionId);
      },
      contextProviders: [{ provide: (request) => memory.context(request) }],
      tools: [
        {
          definition: manifest.tools[0] as ToolDefinition,
          execute: (input, context) =>
            search(input, context.projectId, context.signal),
        },
      ],
      services: {
        "yomni.memory.query": {
          contract: "yomni.memory.query",
          apiVersion: 1,
          methods: {
            search: {
              timeoutMs: 30_000,
              call: (input, context) =>
                search(input, context.projectId, context.signal),
            },
          },
        },
      },
      renderers: [
        {
          id: "yomni.memory.panel",
          scope: "conversation",
          frontend: "memory",
          restoreVersion: 1,
          launcher: {
            title: "Memory",
            icon: "box",
            locales: { "zh-CN": { title: "记忆" } },
          },
          requiredPermissions: [],
          actions: [
            "configure",
            "connect",
            "automatic",
            "refresh",
            "search",
            "page",
            "source",
            "forget",
            "transfer-open",
            "transfer-browse",
            "transfer-preview",
            "transfer-commit",
            "transfer-close",
          ],
          actionLimits: { maxValueChars: 18000, timeoutMs: 60_000 },
          async render(_request, context) {
            const project = context.projectId;
            if (!project)
              return {
                title: "记忆",
                children: [{ type: "text", text: "打开项目后查看记忆" }],
              };
            const view = state(project);
            const currentTransfer = transfer.view(transferScope(project, context.sessionId));
            const config = store.config;
            const [modelList, hasKey] = await Promise.all([
              models.list().catch(() => []),
              host.localData?.hasSecret(`engine-key-${config.mode}`),
              runtime.engine && Date.now() - (loadedAt.get(project) ?? 0) > 5_000
                ? refresh(project, AbortSignal.any([host.signal, AbortSignal.timeout(8_000)]))
                : undefined,
            ]);
            const data: MemoryView = {
              config,
              models: modelList,
              hasKey: hasKey ?? false,
              status: runtime.status,
              pending: Object.values(store.sources).filter(
                (source) =>
                  source.project === project &&
                  !["done", "deleted"].includes(source.state),
              ).length,
              ...view,
              ...(currentTransfer ? { transfer: currentTransfer } : {}),
              rows: view.rows.filter((row) =>
                memory.visible(project, row.document),
              ),
            };
            return {
              title: "记忆",
              children: [],
              data,
              live: true,
              scroll: true,
              width: "wide",
            };
          },
          async act(input, context) {
            const project = context.projectId;
            if (!project) return;
            const view = state(project);
            const signal = AbortSignal.any([
              context.signal,
              AbortSignal.timeout(input.id.startsWith("transfer-") ? 55_000 : 12_000),
            ]);
            if (input.id.startsWith("transfer-")) {
              const scope = transferScope(project, context.sessionId);
              if (input.id === "transfer-open") await transfer.open(scope, project, signal);
              else if (input.id === "transfer-close") transfer.close(scope);
              else if (input.id === "transfer-browse") {
                const value = JSON.parse(input.value ?? "{}");
                if (typeof value.source !== "string" || typeof value.target !== "string" || !Number.isSafeInteger(value.offset) || value.offset < 0)
                  throw new Error("Invalid project memory selection");
                await transfer.browse(scope, project, value.source, value.target, value.offset, signal);
              } else if (input.id === "transfer-preview") {
                const ids: unknown = JSON.parse(input.value ?? "[]");
                if (!Array.isArray(ids) || ids.length > transferPageSize || ids.some((id) => typeof id !== "string" || id.length > 256))
                  throw new Error("Invalid project memory selection");
                await transfer.preview(scope, project, [...new Set<string>(ids)], signal);
              } else if (input.id === "transfer-commit") {
                await transfer.commit(scope, project, input.value ?? "", signal);
                const target = transfer.view(scope)?.target;
                if (target) loadedAt.delete(target);
              }
            } else if (input.id === "configure") {
              const value = JSON.parse(input.value ?? "{}") as MemoryConfig & {
                key?: string;
              };
              if (!["local", "remote"].includes(value.mode))
                throw new Error("Invalid mode");
              if (
                value.mode === "local" &&
                (!(value.provider === "yomni"
                  ? value.modelId?.trim()
                  : value.model?.trim()) ||
                  !["yomni", "openai", "ollama", "anthropic", "gemini"].includes(
                    value.provider,
                  ) ||
                  !Number.isInteger(value.port) ||
                  value.port < 1024 ||
                  value.port > 65535)
              ) {
                view.notice = "请填写模型名称和有效端口。";
                changed();
                return;
              }
              try {
                if (value.mode === "remote" && !value.url?.trim())
                  throw new Error("Missing URL");
                for (const url of [
                  value.mode === "remote" ? value.url : value.modelUrl,
                ].filter(Boolean)) {
                  if (!["http:", "https:"].includes(new URL(url).protocol))
                    throw new Error("Invalid URL");
                }
              } catch {
                view.notice = "请填写有效的 http 或 https 服务地址。";
                changed();
                return;
              }
              if (value.key) {
                if (!host.localData) {
                  view.notice =
                    "当前宿主未提供密钥保存能力，请使用无需密钥的本机服务。";
                  changed();
                  return;
                }
                await host.localData.setSecret(
                  `engine-key-${value.mode}`,
                  value.key,
                );
              }
              store.config = {
                mode: value.mode,
                url: value.url,
                port: value.port,
                provider: value.provider,
                modelId: value.modelId ?? "",
                model: value.model.trim(),
                modelUrl: value.modelUrl,
                automatic: store.config.automatic,
                configured: true,
              };
              transfer.reset();
              await store.save();
              view.notice =
                "配置已保存，正在准备记忆服务。首次启动需要下载运行环境和模型。";
              if (connecting) reconnectRequested = true;
              else void runtime.stop().then(connect);
            } else if (input.id === "connect") {
              void connect();
            } else if (input.id === "automatic") {
              store.config.automatic = input.value === "true";
              await store.save();
            } else if (input.id === "search") {
              view.query = (input.value ?? "").slice(0, 4_000);
              view.offset = 0;
              await refresh(project, signal);
            } else if (input.id === "page") {
              view.offset = Math.max(
                0,
                view.offset + (input.value === "next" ? 40 : -40),
              );
              await refresh(project, signal);
            } else if (input.id === "refresh") {
              await refresh(project, signal);
              void tick();
            } else if (input.id === "source") {
              const source = store.sources[input.value ?? ""];
              delete view.source;
              if (
                !source ||
                source.project !== project ||
                !memory.visible(project, source.id)
              )
                return;
              view.source = {
                text:
                  source.text ||
                  (await runtime.engine?.document(
                    project,
                    source.id,
                    signal,
                  )) ||
                  "来源文本不可用",
                label: source.label,
                truncated: source.truncated,
              };
            } else if (input.id === "forget") {
              await memory.forget(project, input.value ?? "");
              delete view.source;
              view.notice = "已停止召回该来源；后台将删除它产生的记忆。";
              void tick();
            }
            changed();
          },
        },
      ],
    };
  };

export const activate: typeof activateContributions = async (host) =>
  toolProviderContributions(
    host,
    agentSupportContributions(host, (await activateContributions(host)) ?? {}),
  );
