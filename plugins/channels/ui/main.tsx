import React, { useEffect, useRef, useState } from "react";
import type {
  PluginHostWorkbenchProps,
  ModelSelection,
  ConversationExecutorCatalog,
  ConversationExecutorRef,
} from "@yomni/contracts";
import {
  Button,
  IconButton,
  CatalogCard,
  CollectionToolbar,
  CollectionState,
  ManagementWorkspace,
  Select as UiSelect,
  Input,
  Textarea,
  Switch,
  Dialog,
  DialogSection,
  DialogFormGrid,
  DialogNotice,
  Tabs,
  TabsList,
  TabsTrigger,
  UiProvider,
  Tooltip,
  Menu,
} from "@yomni/ui";
import {
  Plus as PlusIcon,
  RefreshCw as ArrowsClockwiseIcon,
  MessagesSquare as ChatsCircleIcon,
  Search as MagnifyingGlassIcon,
  Pencil as PencilIcon,
  Trash2 as TrashIcon,
  ArrowLeft as ArrowLeftIcon,
  ArrowUpRight as ArrowUpRightIcon,
} from "@yomni/ui/icons";
import uiCss from "@yomni/ui/host-styles.css";
import css from "./style.css";
import { useHostSurfaceSnapshot } from "@yomni/plugin-sdk/slot-react";
import { ChannelIcon } from "./channel-icon";
import type { ChannelAccount, ChannelKind } from "../src/types";
import type { PublicAccount } from "../src/store";
import type { ChannelDefinition, ChannelField } from "../src/catalog";
import type { ChannelRuntimeStatus, ChannelRuntimePorts } from "../src/runtime";
import type { ChannelDraft } from "../src/ui";

type Models = Awaited<ReturnType<ChannelRuntimePorts["options"]>>["models"];
interface Setup {
  status: string;
  qrImage?: string;
  verificationUrl?: string;
  userCode?: string;
}
interface Data {
  accounts: PublicAccount[];
  catalog: ChannelDefinition[];
  projects: { id: string; name: string }[];
  models: Models;
  modelsByProject: Record<string, Models>;
  executorsByProject: Record<string, ConversationExecutorCatalog["items"]>;
  statuses: Record<string, ChannelRuntimeStatus>;
  routes: {
    accountId: string;
    projectId: string;
    sessionId: string;
    updatedAt: number;
    lastOutcome?: string;
  }[];
  currentProjectId?: string;
  setups: Record<string, Setup>;
  probe?: { id: string; ok: boolean };
}
const emptyData: Data = {
  accounts: [],
  catalog: [],
  projects: [],
  models: [],
  modelsByProject: {},
  executorsByProject: {},
  statuses: {},
  routes: [],
  setups: {},
};
function Select(props: React.ComponentProps<typeof UiSelect>) {
  return props.width === "compact" ? (
    <UiSelect {...props} />
  ) : (
    <div className="yomni-field channels-select-field">
      <span>{props.label}</span>
      <UiSelect {...props} />
    </div>
  );
}
function errorMessage(zh: boolean): string {
  return zh
    ? "操作未完成，请检查凭证、模型和插件授权后重试。"
    : "Check the credentials, model and plugin access, then try again.";
}
export default function ChannelsWorkbench(props: PluginHostWorkbenchProps) {
  const { snapshot, failed, accept } = useHostSurfaceSnapshot(
    props.api,
    props.snapshot,
    props.active,
  );
  const data = (snapshot.view.data as unknown as Data) ?? emptyData;
  const zh = snapshot.locale.startsWith("zh"),
    t = (en: string, cn: string) => (zh ? cn : en);
  const [query, setQuery] = useState(""),
    [tab, setTab] = useState("accounts"),
    [projectFilter, setProjectFilter] = useState("all");
  const [selected, setSelected] = useState<string>(),
    [editor, setEditor] = useState<ChannelDraft>(),
    [remove, setRemove] = useState<PublicAccount>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const working = useRef(0);
  const act = async (id: string, value?: string): Promise<boolean> => {
    if (working.current && id !== "setup.cancel") return false;
    working.current++;
    if (id === "refresh") setRefreshing(true);
    setBusy(true);
    setError("");
    try {
      accept(await props.api.action(id, value));
      return true;
    } catch {
      setError(errorMessage(zh));
      return false;
    } finally {
      working.current--;
      if (id === "refresh") setRefreshing(false);
      setBusy(working.current > 0);
    }
  };
  const add = (kind: ChannelKind = "weixin") => {
    const projectId = data.currentProjectId || data.projects[0]?.id || "";
    const profile = data.modelsByProject[projectId]?.[0];
    setError("");
    setEditor({
      id: "",
      draftId: crypto.randomUUID(),
      kind,
      name:
        data.catalog.find((item) => item.kind === kind)?.[zh ? "zh" : "name"] ||
        kind,
      enabled: true,
      projectId,
      selection: {
        profileId: profile?.profileId || "",
        model: profile?.models[0] || "",
        reasoningEffort: "medium",
      },
      fields: {},
      responseMode: "stream",
      showThinking: false,
      showToolHints: false,
    });
  };
  const account = data.accounts.find((item) => item.id === selected);
  const edit = (item: PublicAccount) => {
    setError("");
    setEditor({ ...item, draftId: item.id });
  };
  const status = (item: PublicAccount) => {
    const state =
      data.statuses[item.id]?.state ??
      (item.enabled ? "connecting" : "disabled");
    return {
      state,
      label: {
        connected: t("Connected", "已连接"),
        connecting: t("Connecting", "连接中"),
        disabled: t("Disabled", "已停用"),
        error: t("Needs attention", "需处理"),
      }[state],
    };
  };
  const title = (kind: ChannelKind) =>
    data.catalog.find((item) => item.kind === kind)?.[zh ? "zh" : "name"] ||
    kind;
  const filtered = data.accounts.filter(
    (item) =>
      (projectFilter === "all" || item.projectId === projectFilter) &&
      `${item.name} ${title(item.kind)}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const filteredCatalog = data.catalog.filter((item) =>
    `${item.name} ${item.zh}`.toLowerCase().includes(query.toLowerCase()),
  );
  const setupGroups = [
    {
      id: "scan",
      title: t("Scan to connect", "扫码接入"),
      entries: filteredCatalog.filter((item) => item.setup),
    },
    {
      id: "manual",
      title: t("Connect with credentials", "凭证接入"),
      entries: filteredCatalog.filter((item) => !item.setup),
    },
  ];
  const routes = account
    ? data.routes
        .filter((route) => route.accountId === account.id)
        .sort((a, b) => b.updatedAt - a.updatedAt)
    : [];
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const returnTo = useRef({ index: 0, scroll: 0 });
  const showAccount = (item: PublicAccount, index: number) => {
    const pane = list.current?.closest(".yomni-management-content");
    returnTo.current = { index, scroll: pane?.scrollTop ?? 0 };
    setError("");
    setSelected(item.id);
    if (pane) pane.scrollTop = 0;
    requestAnimationFrame(() => back.current?.focus({ preventScroll: true }));
  };
  const leaveDetail = () => {
    const id = account?.id;
    setSelected(undefined);
    requestAnimationFrame(() => {
      const pane = list.current?.closest(".yomni-management-content");
      if (pane) pane.scrollTop = returnTo.current.scroll;
      const rows = list.current?.querySelectorAll<HTMLButtonElement>(
        ".yomni-catalog-card-open",
      );
      const currentIndex = filtered.findIndex((item) => item.id === id);
      rows?.[currentIndex < 0 ? returnTo.current.index : currentIndex]?.focus({
        preventScroll: true,
      });
    });
  };
  const emptyConnections = tab === "accounts" && data.accounts.length === 0;
  const emptyResults =
    tab === "accounts" ? filtered.length === 0 : filteredCatalog.length === 0;
  return (
    <>
      <style>{uiCss + css}</style>
      <UiProvider
        inheritTheme
        theme={snapshot.theme?.mode ?? "light"}
        accent={snapshot.theme?.accent ?? "#4141fd"}
        locale={zh ? "zh-CN" : "en"}
        density="compact"
        portalContainer={props.overlayRoot}
        className="channels-scope"
      >
        <ManagementWorkspace
          className="channels-page yomni-workbench-collection"
          variant="collection"
          title={t("Channels", "通道")}
          actions={
            account ? (
              <div className="channels-detail-actions">
                <Button
                  size="small"
                  variant="outline"
                  disabled={busy}
                  onClick={() => edit(account)}
                >
                  <PencilIcon size={14} />
                  {t("Edit channel", "编辑通道")}
                </Button>
                <Menu
                  size="compact"
                  label={t("Channel actions", "通道操作")}
                  items={[
                    {
                      label: t("Reconnect", "重新连接"),
                      icon: ArrowsClockwiseIcon,
                      disabled: busy || !account.enabled,
                      onSelect: () => void act("reconnect", account.id),
                    },
                    {
                      label: t("Remove channel", "移除通道"),
                      icon: TrashIcon,
                      separatorBefore: true,
                      onSelect: () => setRemove(account),
                    },
                  ]}
                />
              </div>
            ) : (
              <>
                <Tooltip content={t("Refresh", "刷新")}>
                  <IconButton
                    aria-label={t("Refresh", "刷新")}
                    variant="quiet"
                    size="icon"
                    disabled={busy}
                    aria-busy={refreshing || undefined}
                    onClick={() => void act("refresh")}
                  >
                    <ArrowsClockwiseIcon size={15} />
                  </IconButton>
                </Tooltip>
                <Button
                  size="small"
                  variant="outline"
                  onClick={() => add()}
                  disabled={busy}
                >
                  <PlusIcon size={15} />
                  {t("Add channel", "添加通道")}
                </Button>
              </>
            )
          }
        >
          {(error || failed) && !editor && (
            <DialogNotice tone="error">
              {error || errorMessage(zh)}
            </DialogNotice>
          )}
          {account ? (
            <section className="channels-detail yomni-workbench-reveal">
              <div className="channels-detail-top">
                <Button
                  size="small"
                  variant="quiet"
                  ref={back}
                  onClick={leaveDetail}
                >
                  <ArrowLeftIcon size={14} />
                  {t("Back", "返回")}
                </Button>
              </div>
              <div className="channels-detail-heading">
                <ChannelIcon kind={account.kind} size={34} />
                <div>
                  <h2>{account.name}</h2>
                  <span>{title(account.kind)}</span>
                </div>
                <span
                  className={`channels-status channels-status-${status(account).state}`}
                >
                  {status(account).label}
                </span>
                <Switch
                  label={t("Enable channel", "启用通道")}
                  checked={account.enabled}
                  disabled={busy}
                  onCheckedChange={() => void act("toggle", account.id)}
                />
              </div>
              <dl className="channels-metadata">
                <div>
                  <dt>{t("Project", "项目")}</dt>
                  <dd>
                    {data.projects.find(
                      (project) => project.id === account.projectId,
                    )?.name || t("Unavailable", "不可用")}
                  </dd>
                </div>
                <div>
                  <dt>{t("Model", "模型")}</dt>
                  <dd>
                    {account.selection.model || t("Unavailable", "不可用")}
                  </dd>
                </div>
                <div>
                  <dt>{t("Response", "回复方式")}</dt>
                  <dd>
                    {account.responseMode === "stream"
                      ? t("Streaming", "流式")
                      : t("Complete reply", "完整回复")}
                  </dd>
                </div>
              </dl>
              {status(account).state === "error" && (
                <DialogNotice tone="error">
                  {t(
                    "Check this channel's credentials and network, then reconnect.",
                    "请检查此通道的凭证与网络后重新连接。",
                  )}
                </DialogNotice>
              )}
              <section className="channels-history">
                <h3>
                  {t("Conversations", "对话")} <span>{routes.length}</span>
                </h3>
                {routes.length === 0 ? (
                  <CollectionState
                    icon={<ChatsCircleIcon />}
                    title={t("No conversations yet", "暂无对话")}
                    description={t(
                      "Send a message through this channel to start a conversation.",
                      "从此通道发送消息即可开始对话。",
                    )}
                  />
                ) : (
                  <div className="channels-conversations">
                    {routes.map((route, i) => (
                      <div key={route.sessionId}>
                        <span>
                          {t("Conversation", "对话")} {i + 1}
                        </span>
                        <time>
                          {new Date(route.updatedAt).toLocaleString(
                            snapshot.locale,
                          )}
                        </time>
                        <Tooltip content={t("Open conversation", "打开对话")}>
                          <IconButton
                            size="icon"
                            variant="quiet"
                            aria-label={t("Open conversation", "打开对话")}
                            onClick={() =>
                              void props.api
                                .openConversation(route.sessionId)
                                .catch(() => setError(errorMessage(zh)))
                            }
                          >
                            <ArrowUpRightIcon size={14} />
                          </IconButton>
                        </Tooltip>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </section>
          ) : (
            <>
              <Tabs
                value={tab}
                onValueChange={setTab}
                variant="underline"
                size="small"
              >
                <TabsList aria-label={t("Channel views", "通道视图")}>
                  <TabsTrigger value="accounts" count={data.accounts.length}>
                    {t("Connections", "连接")}
                  </TabsTrigger>
                  <TabsTrigger value="catalog" count={data.catalog.length}>
                    {t("All channels", "所有通道")}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <CollectionToolbar
                layout="split"
                search={
                  <Input
                    hideLabel
                    label={t("Search channels", "搜索通道")}
                    placeholder={t("Search channels", "搜索通道")}
                    value={query}
                    onChange={setQuery}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Escape" &&
                        query &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.stopPropagation();
                        setQuery("");
                      }
                    }}
                    leftIcon={<MagnifyingGlassIcon size={14} />}
                  />
                }
                filters={
                  tab === "accounts" ? (
                    <Select
                      label={t("Project", "项目")}
                      width="compact"
                      value={projectFilter}
                      onValueChange={setProjectFilter}
                      options={[
                        { value: "all", label: t("All projects", "所有项目") },
                        ...data.projects.map((project) => ({
                          value: project.id,
                          label: project.name,
                        })),
                      ]}
                    />
                  ) : undefined
                }
              />
              <div
                key={tab}
                ref={list}
                className="channels-grid yomni-workbench-reveal"
              >
                {emptyResults ? (
                  <CollectionState
                    fill
                    variant="outlined"
                    icon={
                      emptyConnections ? (
                        <ChatsCircleIcon />
                      ) : (
                        <MagnifyingGlassIcon />
                      )
                    }
                    title={
                      emptyConnections
                        ? t("No channels connected", "尚未连接通道")
                        : t("No matching channels", "没有匹配的通道")
                    }
                    action={
                      emptyConnections ? (
                        <Button
                          size="small"
                          variant="primary"
                          disabled={busy}
                          onClick={() => add()}
                        >
                          <PlusIcon size={14} />
                          {t("Add channel", "添加通道")}
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          variant="outline"
                          onClick={() => {
                            setQuery("");
                            setProjectFilter("all");
                          }}
                        >
                          {t("Clear filters", "清除筛选")}
                        </Button>
                      )
                    }
                  />
                ) : tab === "accounts" ? (
                  <div className="yomni-workbench-rows channels-accounts">
                    {filtered.map((item, index) => (
                      <CatalogCard
                        key={item.id}
                        layout="row"
                        title={item.name}
                        description={[
                          title(item.kind),
                          data.projects.find(
                            (project) => project.id === item.projectId,
                          )?.name || t("Unavailable", "不可用"),
                        ].join(" · ")}
                        icon={<ChannelIcon kind={item.kind} size={28} />}
                        metadata={
                          <>
                            {item.selection.model && (
                              <span className="channels-model">
                                {item.selection.model}
                              </span>
                            )}
                            <span
                              className={
                                "channels-status channels-status-" +
                                status(item).state
                              }
                            >
                              {status(item).label}
                            </span>
                          </>
                        }
                        action={
                          <div className="channels-card-actions">
                            <Button
                              size="small"
                              variant="quiet"
                              aria-label={t(
                                `Edit ${item.name}`,
                                `编辑 ${item.name}`,
                              )}
                              disabled={busy}
                              onClick={() => edit(item)}
                            >
                              <PencilIcon size={14} />
                              {t("Edit", "编辑")}
                            </Button>
                            <Switch
                              label={t(
                                `Enable ${item.name}`,
                                `启用 ${item.name}`,
                              )}
                              checked={item.enabled}
                              disabled={busy}
                              onCheckedChange={() =>
                                void act("toggle", item.id)
                              }
                            />
                          </div>
                        }
                        onOpen={() => showAccount(item, index)}
                      />
                    ))}
                  </div>
                ) : (
                  setupGroups
                    .filter((group) => group.entries.length)
                    .map((group) => (
                      <section
                        key={group.id}
                        className="channels-catalog-group"
                      >
                        <h3>
                          {group.title} <span>{group.entries.length}</span>
                        </h3>
                        <div className="channels-catalog">
                          {group.entries.map((item) => (
                            <CatalogCard
                              key={item.kind}
                              layout="row"
                              title={zh ? item.zh : item.name}
                              icon={<ChannelIcon kind={item.kind} size={30} />}
                              action={
                                <Button
                                  size="small"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => add(item.kind)}
                                >
                                  {t("Connect", "连接")}
                                </Button>
                              }
                              onOpen={() => {
                                if (!busy) add(item.kind);
                              }}
                            />
                          ))}
                        </div>
                      </section>
                    ))
                )}
              </div>
            </>
          )}
        </ManagementWorkspace>
        {editor && (
          <Editor
            key={editor.draftId}
            draft={editor}
            data={data}
            zh={zh}
            busy={busy}
            error={error}
            act={act}
            close={() => {
              const id = editor.draftId || editor.id;
              if (
                data.setups[id]?.status === "pending" ||
                data.setups[id]?.status === "scanned"
              )
                void act("setup.cancel", id);
              setEditor(undefined);
              setError("");
            }}
            saved={() => {
              setEditor(undefined);
              setTab("accounts");
            }}
          />
        )}
        <Dialog
          open={!!remove}
          onOpenChange={(open) => {
            if (!open) setRemove(undefined);
          }}
          title={t("Remove channel", "移除通道")}
          description={t(
            "The connection will stop. Existing Yomni conversations will remain available.",
            "连接将停止，已有的 Yomni 对话仍会保留。",
          )}
          size="compact"
          footer={
            <>
              <Button
                variant="quiet"
                size="small"
                onClick={() => setRemove(undefined)}
              >
                {t("Cancel", "取消")}
              </Button>
              <Button
                variant="outline"
                size="small"
                disabled={busy}
                onClick={async () => {
                  if (remove && (await act("remove", remove.id))) {
                    setRemove(undefined);
                    setSelected(undefined);
                  }
                }}
              >
                {t("Remove", "移除")}
              </Button>
            </>
          }
        >
          <p>{remove?.name}</p>
        </Dialog>
      </UiProvider>
    </>
  );
}

function Editor({
  draft: initial,
  data,
  zh,
  busy,
  error,
  act,
  close,
  saved,
}: {
  draft: ChannelDraft;
  data: Data;
  zh: boolean;
  busy: boolean;
  error: string;
  act(id: string, value?: string): Promise<boolean>;
  close(): void;
  saved(): void;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [draft, setDraft] = useState(initial),
    [mode, setMode] = useState(initial.id ? "manual" : "quick"),
    [localError, setLocalError] = useState("");
  const definition = data.catalog.find((item) => item.kind === draft.kind)!;
  const setupKey = draft.draftId || draft.id,
    setup = data.setups[setupKey];
  const polling = useRef(false);
  useEffect(() => {
    if (!setup || !["pending", "scanned"].includes(setup.status)) return;
    let alive = true;
    const timer = setInterval(() => {
      if (polling.current || busy || !alive) return;
      polling.current = true;
      void act("setup.poll", setupKey).finally(() => {
        polling.current = false;
      });
    }, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [setup?.status, setupKey, busy]);
  const models = data.modelsByProject[draft.projectId] ?? [];
  const profile = models.find(
    (model) => model.profileId === draft.selection.profileId,
  );
  const patch = (value: Partial<ChannelDraft>) =>
    setDraft((current) => ({ ...current, ...value }));
  const field = (key: string, value: unknown) =>
    setDraft((current) => ({
      ...current,
      fields: { ...current.fields, [key]: value },
    }));
  const selection = (value: Partial<ModelSelection>) =>
    patch({ selection: { ...draft.selection, ...value } });
  const serialize = () => JSON.stringify(draft);
  const submit = async () => {
    setLocalError("");
    if (
      !draft.name.trim() ||
      !draft.projectId ||
      !draft.selection.profileId ||
      !draft.selection.model
    ) {
      setLocalError(
        t("Choose a name, project and model.", "请选择名称、项目与模型。"),
      );
      return;
    }
    if (await act("save", serialize())) saved();
  };
  const credentialsReady = setup?.status === "success";
  const secretKeys =
    (initial as ChannelDraft & { secretKeys?: string[] }).secretKeys ?? [];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={
        initial.id
          ? t("Edit channel", "编辑通道")
          : t("Add channel", "添加通道")
      }
      size="form"
      className="channels-editor"
      icon={<ChannelIcon kind={draft.kind} size={20} />}
      footer={
        <>
          <Button size="small" variant="quiet" onClick={close}>
            {t("Cancel", "取消")}
          </Button>
          <Button
            size="small"
            variant="outline"
            disabled={busy}
            onClick={() => void act("probe", serialize())}
          >
            {t("Test connection", "测试连接")}
          </Button>
          <Button
            size="small"
            variant="primary"
            disabled={busy}
            onClick={() => void submit()}
          >
            {t("Save", "保存")}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {(error || localError) && (
          <DialogNotice tone="error">{localError || error}</DialogNotice>
        )}
        {data.probe?.id === setupKey && (
          <DialogNotice tone={data.probe.ok ? "success" : "error"}>
            {data.probe.ok
              ? t("Connection verified.", "连接验证成功。")
              : t(
                  "Connection failed. Check credentials and network, then try again.",
                  "连接失败，请检查凭证与网络后重试。",
                )}
          </DialogNotice>
        )}
        <DialogSection title={t("Channel details", "通道信息")}>
          <DialogFormGrid>
            <Select
              label={t("Channel", "通道")}
              value={draft.kind}
              disabled={!!initial.id || busy}
              onValueChange={(value) => {
                patch({
                  kind: value as ChannelKind,
                  name:
                    data.catalog.find((item) => item.kind === value)?.[
                      zh ? "zh" : "name"
                    ] || value,
                  fields: {},
                  draftId: crypto.randomUUID(),
                });
                setMode("quick");
              }}
              options={data.catalog.map((item) => ({
                value: item.kind,
                label: zh ? item.zh : item.name,
                icon: <ChannelIcon kind={item.kind} size={16} />,
              }))}
            />
            <Input
              label={t("Name", "名称")}
              value={draft.name}
              onChange={(name) => patch({ name })}
              required
            />
            <Select
              label={t("Project", "项目")}
              value={draft.projectId}
              onValueChange={(projectId) => {
                const model = data.modelsByProject[projectId]?.[0];
                patch({
                  projectId,
                  executor: undefined,
                  selection: {
                    profileId: model?.profileId || "",
                    model: model?.models[0] || "",
                    reasoningEffort: "medium",
                  },
                });
              }}
              options={data.projects.map((item) => ({
                value: item.id,
                label: item.name,
              }))}
            />
            <Select
              label={t("Agent", "智能体")}
              value={
                draft.executor ? JSON.stringify(draft.executor) : "default"
              }
              onValueChange={(value) =>
                patch({
                  executor:
                    value === "default"
                      ? undefined
                      : (JSON.parse(value) as ConversationExecutorRef),
                })
              }
              options={[
                { value: "default", label: t("Default agent", "默认智能体") },
                ...(data.executorsByProject?.[draft.projectId] ?? [])
                  .filter((item) => item.kind !== "default")
                  .map((item) => ({
                    value: JSON.stringify(item.reference),
                    label: item.name,
                  })),
              ]}
            />
          </DialogFormGrid>
        </DialogSection>
        <DialogSection title={t("Model settings", "模型设置")}>
          <DialogFormGrid>
            <Select
              label={t("Model provider", "模型供应商")}
              value={draft.selection.profileId}
              onValueChange={(profileId) =>
                selection({
                  profileId,
                  model:
                    models.find((item) => item.profileId === profileId)
                      ?.models[0] || "",
                })
              }
              options={models.map((item) => ({
                value: item.profileId,
                label: item.name,
              }))}
            />
            <Select
              label={t("Model", "模型")}
              value={draft.selection.model}
              onValueChange={(model) => selection({ model })}
              options={(profile?.models ?? []).map((model) => ({
                value: model,
                label: model,
              }))}
            />
            <Select
              label={t("Reasoning effort", "推理强度")}
              value={draft.selection.reasoningEffort}
              onValueChange={(reasoningEffort) =>
                selection({
                  reasoningEffort:
                    reasoningEffort as ModelSelection["reasoningEffort"],
                })
              }
              options={(
                profile?.efforts?.[draft.selection.model] ?? [
                  "low",
                  "medium",
                  "high",
                ]
              ).map((effort) => ({
                value: effort,
                label:
                  (
                    {
                      low: t("Low", "低"),
                      medium: t("Medium", "中"),
                      high: t("High", "高"),
                      xhigh: t("Extra high", "极高"),
                      none: t("None", "无"),
                      minimal: t("Minimal", "最低"),
                    } as Record<string, string>
                  )[effort] || effort,
              }))}
            />
          </DialogFormGrid>
        </DialogSection>
        <DialogSection
          title={t("Credentials", "凭证")}
          actions={
            definition.url && (
              <a href={definition.url} target="_blank" rel="noreferrer">
                {t("Open setup", "打开配置")}
              </a>
            )
          }
        >
          {definition.setup && !initial.id && !definition.quickOnly && (
            <Tabs
              value={mode}
              onValueChange={setMode}
              variant="underline"
              size="small"
            >
              <TabsList aria-label={t("Setup mode", "配置方式")}>
                <TabsTrigger value="quick">
                  {t("Scan to connect", "扫码连接")}
                </TabsTrigger>
                <TabsTrigger value="manual">
                  {t("Manual", "手动配置")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}
          {definition.setup &&
          !initial.id &&
          (mode === "quick" || definition.quickOnly) ? (
            <div className="channels-setup">
              {setup?.qrImage && !credentialsReady && (
                <img
                  src={setup.qrImage}
                  width={200}
                  height={200}
                  alt={t("Channel connection QR code", "通道连接二维码")}
                />
              )}
              {setup?.userCode && !credentialsReady && (
                <code>{setup.userCode}</code>
              )}
              {setup?.verificationUrl && !credentialsReady && (
                <a
                  href={setup.verificationUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Open verification", "打开验证页面")}
                </a>
              )}
              {setup?.status === "scanned" && (
                <p role="status">
                  {t("Confirm on your phone.", "请在手机上确认。")}
                </p>
              )}
              {credentialsReady ? (
                <DialogNotice tone="success">
                  {t(
                    "Account connected. Save to start receiving messages.",
                    "账号已连接，保存后即可接收消息。",
                  )}
                </DialogNotice>
              ) : (
                <Button
                  variant="outline"
                  size="small"
                  disabled={
                    busy ||
                    setup?.status === "pending" ||
                    setup?.status === "scanned"
                  }
                  onClick={() => void act("setup.begin", serialize())}
                >
                  {setup?.status === "expired"
                    ? t("Generate a new code", "重新生成二维码")
                    : setup?.status === "pending" || setup?.status === "scanned"
                      ? t("Waiting for confirmation", "等待确认")
                      : t("Generate QR code", "生成二维码")}
                </Button>
              )}
            </div>
          ) : (
            <DialogFormGrid>
              {definition.fields
                .filter((item) => item.key !== "group_context")
                .map((item) => (
                  <CredentialField
                    key={item.key}
                    item={item}
                    value={draft.fields[item.key]}
                    configured={secretKeys.includes(item.key)}
                    zh={zh}
                    onChange={(value) => field(item.key, value)}
                  />
                ))}
            </DialogFormGrid>
          )}
        </DialogSection>
        <GroupPolicy
          value={{
            ...(draft.kind !== "qq" &&
            draft.fields.group_activation === "always"
              ? { visibility: "all", activation: "always" }
              : {}),
            ...(typeof draft.fields.group_context === "object"
              ? (draft.fields.group_context as Record<string, unknown>)
              : {}),
          }}
          onChange={(value) => field("group_context", value)}
          zh={zh}
        />
        <DialogSection title={t("Replies", "回复")}>
          <DialogFormGrid>
            <Select
              label={t("Response mode", "回复方式")}
              value={draft.responseMode}
              onValueChange={(value) =>
                patch({ responseMode: value as ChannelAccount["responseMode"] })
              }
              options={[
                { value: "stream", label: t("Streaming", "流式") },
                { value: "invoke", label: t("Complete reply", "完整回复") },
              ]}
            />
            <Switch
              showLabel
              label={t("Enabled", "启用")}
              checked={draft.enabled}
              onCheckedChange={(enabled) => patch({ enabled })}
            />
            <Switch
              showLabel
              label={t("Show thinking", "显示思考")}
              checked={draft.showThinking}
              disabled={draft.responseMode !== "stream"}
              onCheckedChange={(showThinking) => patch({ showThinking })}
            />
            <Switch
              showLabel
              label={t("Show tool activity", "显示工具活动")}
              checked={draft.showToolHints}
              disabled={draft.responseMode !== "stream"}
              onCheckedChange={(showToolHints) => patch({ showToolHints })}
            />
          </DialogFormGrid>
        </DialogSection>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
function CredentialField({
  item,
  value,
  configured,
  zh,
  onChange,
}: {
  item: ChannelField;
  value: unknown;
  configured: boolean;
  zh: boolean;
  onChange(value: unknown): void;
}) {
  const label = zh ? item.zh : item.label;
  if (item.type === "boolean")
    return (
      <Switch
        showLabel
        label={label}
        checked={
          typeof value === "boolean" ? value : (item.defaultValue ?? true)
        }
        onCheckedChange={onChange}
      />
    );
  if (item.type === "json" || item.type === "list" || item.type === "textarea")
    return (
      <Textarea
        label={label}
        rows={2}
        value={
          Array.isArray(value)
            ? value.join("\n")
            : typeof value === "object"
              ? JSON.stringify(value, null, 2)
              : String(value ?? "")
        }
        onChange={(event) => onChange(event.target.value)}
      />
    );
  return (
    <Input
      label={label}
      type={
        item.secret ? "password" : item.type === "number" ? "number" : "text"
      }
      autoComplete={item.secret ? "new-password" : "off"}
      value={String(value ?? "")}
      onChange={onChange}
      placeholder={
        configured
          ? zh
            ? "已保存，留空保留"
            : "Saved, leave blank to keep"
          : item.placeholder
      }
    />
  );
}
function GroupPolicy({
  value,
  onChange,
  zh,
}: {
  value: unknown;
  onChange(value: Record<string, unknown>): void;
  zh: boolean;
}) {
  const t = (en: string, cn: string) => (zh ? cn : en);
  const policy = {
    enabled: true,
    visibility: "auto",
    activation: "mention",
    history_limit: 10,
    history_ttl_seconds: 300,
    clear_after_reply: true,
    ...(typeof value === "object" && value
      ? (value as Record<string, unknown>)
      : {}),
  };
  const patch = (next: Record<string, unknown>) =>
    onChange({ ...policy, ...next });
  return (
    <DialogSection title={t("Group context", "群聊上下文")}>
      <Switch
        showLabel
        label={t("Use group context", "使用群聊上下文")}
        checked={!!policy.enabled}
        onCheckedChange={(enabled) => patch({ enabled })}
      />
      {policy.enabled && (
        <DialogFormGrid>
          <Select
            label={t("Messages to read", "读取消息")}
            value={String(policy.visibility)}
            onValueChange={(visibility) =>
              patch({
                visibility,
                ...(visibility !== "all" ? { activation: "mention" } : {}),
                history: visibility === "mention_only" ? "none" : "recent",
              })
            }
            options={[
              { value: "auto", label: t("Automatic", "自动") },
              { value: "mention_only", label: t("Mentions only", "仅被提及") },
              {
                value: "mention_recent",
                label: t("Mentions and recent context", "被提及与近期上下文"),
              },
              { value: "all", label: t("All messages", "所有消息") },
            ]}
          />
          <Select
            label={t("Reply when", "回复时机")}
            value={String(policy.activation)}
            onValueChange={(activation) => patch({ activation })}
            options={[
              { value: "mention", label: t("Mentioned", "被提及") },
              {
                value: "always",
                label: t("Every message", "每条消息"),
                disabled: policy.visibility !== "all",
              },
            ]}
          />
          <Input
            label={t("History limit", "历史条数")}
            type="number"
            min={0}
            max={50}
            disabled={policy.visibility === "mention_only"}
            value={Number(policy.history_limit)}
            onChange={(history_limit) =>
              patch({
                history_limit: Math.max(0, Math.min(50, Number(history_limit))),
              })
            }
          />
          <Input
            label={t("History lifetime (seconds)", "历史保留时间（秒）")}
            type="number"
            min={0}
            value={Number(policy.history_ttl_seconds)}
            onChange={(history_ttl_seconds) =>
              patch({
                history_ttl_seconds: Math.max(0, Number(history_ttl_seconds)),
              })
            }
          />
          <Switch
            showLabel
            label={t("Clear after reply", "回复后清除")}
            checked={!!policy.clear_after_reply}
            onCheckedChange={(clear_after_reply) =>
              patch({ clear_after_reply })
            }
          />
        </DialogFormGrid>
      )}
    </DialogSection>
  );
}
