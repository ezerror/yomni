import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { yomni } from "@yomni/plugin-sdk";
import type { PluginSurfaceSnapshot } from "@yomni/contracts";
import {
  Button,
  Dialog,
  IconButton,
  Input,
  ModelSelect,
  Select,
  Switch,
  Tooltip,
  UiProvider,
} from "@yomni/ui";
import {
  Brain,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  FileText,
  Copy,
} from "@yomni/ui/icons";
import type { MemoryConfig, MemoryRow, MemoryView } from "../src/types";
import "@yomni/ui/styles.css";
import "./style.css";
import { TransferDialog } from "./TransferDialog";

type Action = (id: string, value?: string) => Promise<boolean | void>;
export function MemoryPanel({
  snapshot,
  act,
  busy = false,
  refreshing = false,
}: {
  snapshot: PluginSurfaceSnapshot;
  act: Action;
  busy?: boolean;
  refreshing?: boolean;
}) {
  const data = snapshot.view.data as MemoryView | undefined;
  const [query, setQuery] = useState("");
  const [settings, setSettings] = useState(false);
  const [source, setSource] = useState(false);
  const [forget, setForget] = useState<MemoryRow>();
  const [transfer, setTransfer] = useState(false);
  const transferLabel = snapshot.locale.startsWith("zh") ? "复制项目记忆" : "Copy project memories";
  const colors = Object.fromEntries(
    Object.entries(snapshot.theme?.colors ?? {}).map(([key, value]) => [
      `--yomni-${key}`,
      value,
    ]),
  ) as React.CSSProperties;
  if (!data) return <p>打开项目后查看记忆。</p>;
  return (
    <UiProvider
      theme={snapshot.theme?.mode ?? "light"}
      density="compact"
      style={colors}
    >
      <main className="memory-panel">
        <header>
          <Brain size={16} />
          <h1>项目记忆</h1>
          <span className="memory-status" role="status">
            {data.status}
          </span>
          <Tooltip content={transferLabel}>
            <IconButton
              size="icon"
              variant="quiet"
              aria-label={transferLabel}
              disabled={busy || data.status !== "已连接"}
              onClick={() => void act("transfer-open").then((result) => {
                if (result !== false) setTransfer(true);
              })}
            >
              <Copy size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip content="连接设置">
            <IconButton
              size="icon"
              variant="quiet"
              aria-label="连接设置"
              onClick={() => setSettings(true)}
            >
              <Settings size={15} />
            </IconButton>
          </Tooltip>
        </header>
        <div className="memory-toolbar">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void act("search", query);
            }}
          >
            <Input
              label="搜索项目记忆"
              hideLabel
              placeholder="搜索事实、偏好或约定…"
              value={query}
              onChange={setQuery}
              leftIcon={<Search size={14} />}
            />
            <Button
              size="small"
              disabled={busy || !data.config.configured}
              type="submit"
            >
              搜索
            </Button>
          </form>
          <Tooltip content="刷新记忆">
            <IconButton
              size="icon"
              variant="quiet"
              aria-label="刷新记忆"
              aria-busy={refreshing || undefined}
              disabled={busy}
              onClick={() => {
                void act("refresh");
              }}
            >
              <RefreshCw size={15} />
            </IconButton>
          </Tooltip>
        </div>
        <div className="memory-summary">
          <Switch
            label="自动记忆"
            showLabel
            checked={data.config.automatic}
            onCheckedChange={(checked) => {
              void act("automatic", String(checked));
            }}
            disabled={busy}
          />
          <span>
            {data.pending ? `${data.pending} 个来源待处理` : "当前项目独立保存"}
          </span>
        </div>
        {data.notice && (
          <p className="memory-notice" role="status">
            {data.notice}
          </p>
        )}
        {!data.config.configured ? (
          <section className="memory-empty">
            <Brain size={28} />
            <h2>让对话延续下去</h2>
            <p>选择 Yomni 中已配置的模型，自动提取并检索项目记忆。</p>
            <Button
              size="small"
              variant="primary"
              onClick={() => setSettings(true)}
            >
              配置记忆服务
            </Button>
          </section>
        ) : data.status !== "已连接" ? (
          <section className="memory-empty">
            <p>{data.status}</p>
            <Button
              size="small"
              disabled={busy || data.status === "正在连接"}
              onClick={() => {
                void act("connect");
              }}
            >
              重新连接
            </Button>
          </section>
        ) : !data.rows.length ? (
          <section className="memory-empty">
            <h2>
              {data.query ? "没有找到相关记忆" : "记忆会从下一次对话开始积累"}
            </h2>
            <p>
              {data.query
                ? "换一种说法搜索，或清空搜索查看全部。"
                : "处理完成后点击刷新查看。历史会话不会自动回填。"}
            </p>
          </section>
        ) : (
          <ul className="memory-list">
            {data.rows.map((row) => (
              <li key={row.id}>
                <div className="memory-row-heading">
                  <span>
                    {row.type === "observation" ? "综合记忆" : "事实"}
                  </span>
                  <time>
                    {row.date ? new Date(row.date).toLocaleDateString() : ""}
                  </time>
                </div>
                <p>{row.text}</p>
                <div className="memory-row-footer">
                  <span>{row.entities.slice(0, 4).join(" · ")}</span>
                  <div>
                    <Tooltip content="查看来源">
                      <IconButton
                        size="icon"
                        variant="quiet"
                        aria-label="查看来源"
                        disabled={busy || !row.document}
                        onClick={() => {
                          void act("source", row.document).then((result) => {
                            if (result !== false) setSource(true);
                          });
                        }}
                      >
                        <FileText size={14} />
                      </IconButton>
                    </Tooltip>
                    <Tooltip content="忘记这一来源">
                      <IconButton
                        size="icon"
                        variant="quiet"
                        aria-label="忘记这一来源"
                        disabled={busy || !row.document}
                        onClick={() => setForget(row)}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </Tooltip>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data.rows.length > 0 && (
          <footer>
            <span>
              {data.query
                ? `${data.rows.length} 条相关记忆`
                : `共 ${data.total} 条`}
            </span>
            {!data.query && (
              <div>
                <Button
                  size="small"
                  variant="quiet"
                  disabled={busy || data.offset === 0}
                  onClick={() => {
                    void act("page", "previous");
                  }}
                >
                  上一页
                </Button>
                <Button
                  size="small"
                  variant="quiet"
                  disabled={busy || data.offset + 40 >= data.total}
                  onClick={() => {
                    void act("page", "next");
                  }}
                >
                  下一页
                </Button>
              </div>
            )}
          </footer>
        )}
        <Dialog
          open={source}
          onOpenChange={setSource}
          title="记忆来源"
          size="compact"
          footer={
            <Button size="small" onClick={() => setSource(false)}>
              关闭
            </Button>
          }
        >
          <p>{data.source?.label}</p>
          {data.source?.truncated && (
            <p className="memory-notice">
              宿主提供了截断摘要，此来源不代表完整会话。
            </p>
          )}
          <pre className="memory-source">
            {data.source?.text ?? "来源不可用，请重新选择。"}
          </pre>
        </Dialog>
        <Dialog
          open={Boolean(forget)}
          onOpenChange={(open) => {
            if (!open) setForget(undefined);
          }}
          title="忘记这一来源？"
          size="compact"
          footer={
            <>
              <Button
                size="small"
                variant="quiet"
                onClick={() => setForget(undefined)}
              >
                取消
              </Button>
              <Button
                size="small"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  if (forget)
                    void act("forget", forget.document).then((result) => {
                      if (result !== false) setForget(undefined);
                    });
                }}
              >
                忘记
              </Button>
            </>
          }
        >
          <p>
            这段用户消息产生的所有记忆都会删除，并停止自动召回。原始会话不受影响。
          </p>
        </Dialog>
        {settings && (
          <ConnectionDialog
            config={data.config}
            models={data.models}
            hasKey={data.hasKey}
            busy={busy}
            close={() => setSettings(false)}
            act={act}
          />
        )}
        {transfer && (
          <TransferDialog view={data.transfer} locale={snapshot.locale} busy={busy} act={act} close={() => {
            setTransfer(false);
            void act("transfer-close");
          }} />
        )}
      </main>
    </UiProvider>
  );
}

function ConnectionDialog({
  config,
  models,
  hasKey,
  busy,
  close,
  act,
}: {
  config: MemoryConfig;
  models: MemoryView["models"];
  hasKey: boolean;
  busy: boolean;
  close: () => void;
  act: Action;
}) {
  const [draft, setDraft] = useState(config);
  const [key, setKey] = useState("");
  const patch = (value: Partial<MemoryConfig>) =>
    setDraft((current) => ({ ...current, ...value }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="连接记忆服务"
      size="compact"
      footer={
        <>
          <Button size="small" variant="quiet" onClick={close}>
            取消
          </Button>
          <Button
            size="small"
            variant="primary"
            disabled={busy || (draft.mode === "local" && !(draft.provider === "yomni" ? draft.modelId.trim() : draft.model.trim()))}
            onClick={() => {
              void act("configure", JSON.stringify({ ...draft, key })).then(
                (result) => {
                  if (result !== false) close();
                },
              );
            }}
          >
            保存并连接
          </Button>
        </>
      }
    >
      <div className="memory-settings">
        <Select
          label="运行方式"
          value={draft.mode}
          onValueChange={(mode) =>
            patch({ mode: mode as MemoryConfig["mode"] })
          }
          options={[
            { value: "local", label: "本机 Hindsight（自动管理）" },
            { value: "remote", label: "已有 Hindsight 服务" },
          ]}
        />
        {draft.mode === "local" ? (
          <>
            <Select
              label="模型来源"
              value={draft.provider}
              onValueChange={(provider) =>
                patch({
                  provider,
                  modelUrl:
                    provider === "ollama" ? "http://127.0.0.1:11434/v1" : "",
                })
              }
              options={[
                { value: "yomni", label: "Yomni 已配置模型" },
                { value: "ollama", label: "高级：本机 Ollama" },
                { value: "openai", label: "高级：OpenAI 兼容服务" },
                { value: "anthropic", label: "高级：Anthropic" },
                { value: "gemini", label: "高级：Gemini" },
              ]}
            />
            {draft.provider === "yomni" ? (
              <div className="memory-model-choice">
                <ModelSelect
                  label="用于整理记忆的模型"
                  models={models}
                  value={draft.modelId}
                  onValueChange={(modelId) => patch({ modelId })}
                />
                {models.length === 0 && <p>请先在 Yomni 模型设置中启用一个 API 模型。</p>}
              </div>
            ) : (
              <>
                <Input
                  label="模型名称"
                  value={draft.model}
                  onChange={(model) => patch({ model })}
                />
                <Input
                  label="模型地址"
                  value={draft.modelUrl}
                  onChange={(modelUrl) => patch({ modelUrl })}
                  placeholder="留空使用提供商默认地址"
                />
              </>
            )}
            <details>
              <summary>高级设置</summary>
              <Input
                label="记忆服务端口"
                type="number"
                value={draft.port}
                onChange={(port) => patch({ port: Number(port) })}
              />
            </details>
            <p>
              首次连接需要 uv，并会下载 Hindsight 和多语言向量模型。
            </p>
          </>
        ) : (
          <Input
            label="Hindsight 地址"
            value={draft.url}
            onChange={(url) => patch({ url })}
          />
        )}
        {(draft.mode === "remote" || (draft.provider !== "ollama" && draft.provider !== "yomni")) && (
          <Input
            label={draft.mode === "local" ? "模型 API Key" : "服务 API Key"}
            type="password"
            value={key}
            onChange={setKey}
            autoComplete="off"
            placeholder={hasKey ? "已保存，留空保持" : "服务不需要密钥时留空"}
          />
        )}
      </div>
    </Dialog>
  );
}

function App() {
  const [snapshot, setSnapshot] = useState<PluginSurfaceSnapshot>();
  const [busyAction, setBusyAction] = useState<string>();
  const busy = busyAction !== undefined;
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true,
      pending = false,
      again = false;
    const refresh = async () => {
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      try {
        do {
          again = false;
          const next = await yomni.snapshot();
          if (alive) setSnapshot(next);
        } while (alive && again);
      } catch {
        if (alive) setError("暂时无法加载记忆面板，请重新打开。");
      } finally {
        pending = false;
      }
    };
    const stop = yomni.onChanged(() => {
      void refresh();
    });
    const theme = yomni.onThemeChanged((value) =>
      setSnapshot((current) =>
        current ? { ...current, theme: value } : current,
      ),
    );
    void yomni
      .ready()
      .then(refresh)
      .catch(() => setError("无法连接插件，请重新打开面板。"));
    return () => {
      alive = false;
      stop();
      theme();
    };
  }, []);
  const act: Action = async (id, value) => {
    if (busy) return false;
    setBusyAction(id);
    try {
      setSnapshot(await yomni.action(id, value));
      setError("");
      return true;
    } catch {
      setError("操作未完成，请检查配置后重试。");
      return false;
    } finally {
      setBusyAction(undefined);
    }
  };
  return (
    <>
      {error && (
        <p role="alert" className="memory-notice">
          {error}
        </p>
      )}
      {snapshot ? (
        <MemoryPanel
          snapshot={snapshot}
          act={act}
          busy={busy}
          refreshing={busyAction === "refresh"}
        />
      ) : (
        <p>正在加载记忆…</p>
      )}
    </>
  );
}

if (document.getElementById("root"))
  createRoot(document.getElementById("root")!).render(<App />);
