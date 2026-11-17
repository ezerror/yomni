import { useEffect, useRef, useState } from "react";
import type {
  NotificationRecord,
  NotificationSnapshot,
  PluginHostWorkbenchProps,
  PluginSurfaceSnapshot,
} from "@yomni/contracts";
import {
  Button,
  IconButton,
  Input,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
  CollectionToolbar,
  CollectionState,
  ManagementWorkspace,
  UiProvider,
  Tooltip,
  DialogNotice,
  InboxList,
  InboxLayout,
  InboxDetail,
  QuestionInteraction,
} from "@yomni/ui";
import {
  Inbox,
  MessageCircleQuestion,
  ShieldCheck,
  CircleCheck,
  CircleAlert,
  ArrowUpRight,
  RefreshCw,
  Search,
  CheckCheck,
} from "@yomni/ui/icons";
import uiCss from "@yomni/ui/styles.css";
import css from "./inbox.css";
import { inboxItems, type InboxTab } from "./inbox-model";

const copy = {
  en: {
    title: "Inbox",
    now: "Needs attention",
    history: "History",
    search: "Search inbox",
    project: "Project",
    allProjects: "All projects",
    noProject: "Without a project",
    source: "Source",
    allSources: "All sources",
    refresh: "Refresh",
    read: "Mark read",
    readAll: "Mark all read",
    back: "Back",
    open: "Open conversation",
    empty: "You're all caught up",
    noHistory: "No history yet",
    noMatches: "No matching items",
    clear: "Clear filters",
    pending: "Needs you",
    processed: "Handled",
    expired: "Ended",
    checking: "Checking request",
    approve: "Approve once",
    reject: "Reject",
    cancel: "Cancel request",
    failure:
      "The operation did not finish. Your item is still here. Refresh or open the conversation to continue.",
    loading: "Loading inbox",
  },
  zh: {
    title: "收件箱",
    now: "待关注",
    history: "历史",
    search: "搜索收件箱",
    project: "项目",
    allProjects: "所有项目",
    noProject: "无项目",
    source: "来源",
    allSources: "所有来源",
    refresh: "刷新",
    read: "标为已读",
    readAll: "全部已读",
    back: "返回",
    open: "打开对话",
    empty: "暂时没有待关注事项",
    noHistory: "暂无历史记录",
    noMatches: "没有匹配的事项",
    clear: "清除筛选",
    pending: "等待处理",
    processed: "已处理",
    expired: "已结束",
    checking: "正在核对请求",
    approve: "允许一次",
    reject: "拒绝",
    cancel: "取消请求",
    failure: "操作未完成，事项仍保留。请刷新或打开原对话继续处理。",
    loading: "正在加载收件箱",
  },
};

function data(snapshot: PluginSurfaceSnapshot) {
  return (snapshot.view.data as { inbox?: NotificationSnapshot } | undefined)
    ?.inbox;
}
function icon(item: NotificationRecord) {
  const Icon =
    item.kind === "question"
      ? MessageCircleQuestion
      : item.kind === "approval"
        ? ShieldCheck
        : item.level === "error"
          ? CircleAlert
          : item.kind === "result"
            ? CircleCheck
            : Inbox;
  return <Icon size={15} />;
}

export default function InboxWorkbench(props: PluginHostWorkbenchProps) {
  const [snapshot, setSnapshot] = useState(props.snapshot);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<InboxTab>("now");
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("all");
  const [source, setSource] = useState("all");
  const [selectedId, setSelectedId] = useState<string>();
  const [wide, setWide] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const selectedOnce = useRef(false);
  const selectedIndex = useRef(0);
  const operation = useRef(false);
  const mounted = useRef(true);
  const accept = (next: PluginSurfaceSnapshot) =>
    setSnapshot((previous) =>
      (data(next)?.revision ?? 0) >= (data(previous)?.revision ?? 0)
        ? next
        : previous,
    );
  useEffect(() => {
    let alive = true,
      refreshing = false,
      again = false;
    mounted.current = true;
    const refresh = async () => {
      again = true;
      if (refreshing) return;
      refreshing = true;
      try {
        do {
          again = false;
          const next = await props.api.snapshot();
          if (alive) {
            accept(next);
            setFailed(false);
          }
        } while (again && alive);
      } catch {
        if (alive) setFailed(true);
      } finally {
        refreshing = false;
      }
    };
    const off = props.api.onChanged(() => {
      void refresh();
    });
    const theme = props.api.onThemeChanged((value) => {
      if (alive) setSnapshot((current) => ({ ...current, theme: value }));
    });
    if (props.active)
      void props.api
        .ready()
        .then(refresh)
        .catch(() => {
          if (alive) setFailed(true);
        });
    return () => {
      alive = false;
      mounted.current = false;
      off();
      theme();
    };
  }, [props.api, props.active]);
  const t = copy[snapshot.locale.startsWith("zh") ? "zh" : "en"];
  const questionTitle = snapshot.locale.startsWith("zh") ? "问答" : "Questions";
  const inbox = data(snapshot);
  const items = inbox?.items ?? [];
  const shown = inboxItems(items, tab, query, project, source);
  const selected = shown.find((item) => item.id === selectedId);
  useEffect(() => {
    if (!body.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWide((entry?.contentRect.width ?? 0) > 760),
    );
    observer.observe(body.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (wide && shown.length && !selectedId && !selectedOnce.current) {
      selectedOnce.current = true;
      setSelectedId(shown[0]!.id);
    }
  }, [wide, shown.length, selectedId, tab]);
  useEffect(() => {
    if (selectedId && !shown.some((item) => item.id === selectedId))
      setSelectedId(
        shown[Math.min(selectedIndex.current, shown.length - 1)]?.id,
      );
  }, [inbox?.revision, selectedId, tab, query, project, source]);
  const select = (id: string) => {
    selectedOnce.current = true;
    selectedIndex.current = shown.findIndex((item) => item.id === id);
    setSelectedId(id);
    setError(false);
  };
  const act = async (
    id: string,
    item?: NotificationRecord,
    value?: boolean | string | null,
  ) => {
    if (operation.current) return false;
    operation.current = true;
    setBusy(true);
    setError(false);
    try {
      const next = await props.api.action(
        id,
        item
          ? JSON.stringify({
              id: item.id,
              version: item.version ?? 1,
              ...(value !== undefined ? { value } : {}),
            })
          : undefined,
      );
      if (mounted.current) accept(next);
      return true;
    } catch {
      if (mounted.current) setError(true);
      return false;
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const projects = [
    ...new Map(
      items
        .filter((item) => item.projectId)
        .map((item) => [item.projectId!, item.projectLabel || t.project]),
    ).entries(),
  ];
  const sources = [
    ...new Map(items.map((item) => [item.source, item.sourceLabel])).entries(),
  ];
  const hasFilters = !!query.trim() || project !== "all" || source !== "all";
  const clear = () => {
    selectedOnce.current = false;
    setQuery("");
    setProject("all");
    setSource("all");
    setSelectedId(undefined);
  };
  const label = (item: NotificationRecord) =>
    item.checking
      ? t.checking
      : item.pending
        ? t.pending
        : item.resolution === "expired"
          ? t.expired
          : item.resolvedAt
            ? t.processed
            : "";
  const open = async (item: NotificationRecord) => {
    if (!item.target || !("sessionId" in item.target)) return;
    try {
      await props.api.openConversation(item.target.sessionId);
      await act("read", item);
    } catch {
      if (mounted.current) setError(true);
    }
  };
  return (
    <>
      <style>{uiCss + css}</style>
      <UiProvider
        inheritTheme
        theme={snapshot.theme?.mode ?? "light"}
        {...(snapshot.theme?.accent ? { accent: snapshot.theme.accent } : {})}
        locale={snapshot.locale.startsWith("zh") ? "zh-CN" : "en"}
        density="compact"
        portalContainer={props.overlayRoot}
        className="inbox-scope"
      >
        <ManagementWorkspace
          width="full"
          title={t.title}
          className="inbox-workbench"
          navigation={
            <Tabs
              value={tab}
              onValueChange={(value) => {
                selectedOnce.current = false;
                setTab(value as InboxTab);
                setSelectedId(undefined);
                setError(false);
              }}
              variant="underline"
              size="small"
            >
              <TabsList aria-label={t.title}>
                <TabsTrigger
                  value="now"
                  {...(items.some((item) => item.pending)
                    ? { count: items.filter((item) => item.pending).length }
                    : {})}
                >
                  {t.now}
                </TabsTrigger>
                <TabsTrigger value="history">{t.history}</TabsTrigger>
              </TabsList>
            </Tabs>
          }
          actions={
            <>
              <Tooltip content={t.readAll}>
                <IconButton
                  size="icon"
                  variant="quiet"
                  aria-label={t.readAll}
                  disabled={
                    busy || !items.some((item) => !item.read && !item.pending)
                  }
                  onClick={() => void act("readAll")}
                >
                  <CheckCheck size={15} />
                </IconButton>
              </Tooltip>
              <Tooltip content={t.refresh}>
                <IconButton
                  size="icon"
                  variant="quiet"
                  aria-label={t.refresh}
                  disabled={busy}
                  onClick={() => void act("refresh")}
                >
                  <RefreshCw size={15} />
                </IconButton>
              </Tooltip>
            </>
          }
        >
          {(error || failed) && (
            <DialogNotice tone="error">{t.failure}</DialogNotice>
          )}
          <CollectionToolbar
            layout="workbench"
            search={
              <Input
                hideLabel
                label={t.search}
                placeholder={t.search}
                value={query}
                onChange={setQuery}
                leftIcon={<Search size={14} />}
              />
            }
            filters={
              <>
                <Select
                  label={t.project}
                  width="compact"
                  value={project}
                  onValueChange={setProject}
                  options={[
                    { value: "all", label: t.allProjects },
                    { value: "none", label: t.noProject },
                    ...projects.map(([value, label]) => ({ value, label })),
                  ]}
                />
                <Select
                  label={t.source}
                  width="compact"
                  value={source}
                  onValueChange={setSource}
                  options={[
                    { value: "all", label: t.allSources },
                    ...sources.map(([value, label]) => ({ value, label })),
                  ]}
                />
              </>
            }
          />
          <div className="inbox-body" ref={body}>
            {!inbox ? (
              <CollectionState
                placement="centered"
                icon={<Inbox size={24} />}
                title={t.loading}
              />
            ) : !shown.length ? (
              <CollectionState
                placement="centered"
                icon={<Inbox size={24} />}
                title={
                  hasFilters
                    ? t.noMatches
                    : tab === "now"
                      ? t.empty
                      : t.noHistory
                }
                action={
                  hasFilters ? (
                    <Button size="small" variant="quiet" onClick={clear}>
                      {t.clear}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <InboxLayout
                list={
                  <InboxList
                    label={t.title}
                    items={shown.map((item) => ({
                      id: item.id,
                      title: item.request?.questions?.[0]?.title ?? item.title,
                      summary:
                        item.kind === "question" || item.body === item.title
                          ? undefined
                          : item.body,
                      meta: [item.projectLabel, item.sourceLabel]
                        .filter(Boolean)
                        .join(" · "),
                      time: new Date(item.createdAt).toLocaleDateString(
                        snapshot.locale,
                        { month: "short", day: "numeric" },
                      ),
                      pending: item.pending,
                      unread: !item.read,
                      status: item.checking ? t.checking : t.pending,
                      icon: icon(item),
                    }))}
                    selectedId={selectedId}
                    onSelect={select}
                  />
                }
                detail={
                  selected && (
                    <InboxDetail
                      key={selected.id}
                      title={
                        selected.kind === "question"
                          ? questionTitle
                          : selected.title
                      }
                      meta={[
                        selected.projectLabel,
                        selected.sourceLabel,
                        new Date(selected.createdAt).toLocaleString(
                          snapshot.locale,
                        ),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      status={<span>{label(selected)}</span>}
                      onBack={() => setSelectedId(undefined)}
                      backLabel={t.back}
                      actions={
                        <>
                          {selected.target &&
                            "sessionId" in selected.target && (
                              <Button
                                size="small"
                                variant="outline"
                                disabled={busy}
                                onClick={() => void open(selected)}
                              >
                                <ArrowUpRight size={14} />
                                {t.open}
                              </Button>
                            )}
                          {!selected.pending && !selected.read && (
                            <Button
                              size="small"
                              variant="quiet"
                              disabled={busy}
                              onClick={() => void act("read", selected)}
                            >
                              {t.read}
                            </Button>
                          )}
                          {selected.kind === "question" &&
                            selected.pending &&
                            !selected.checking && (
                              <Button
                                size="small"
                                variant="quiet"
                                disabled={busy}
                                onClick={() =>
                                  void act("respond", selected, null)
                                }
                              >
                                {t.cancel}
                              </Button>
                            )}
                        </>
                      }
                    >
                      {selected.kind === "question" &&
                      selected.pending &&
                      !selected.checking &&
                      selected.request?.questions ? (
                        <QuestionInteraction
                          questions={selected.request.questions.map(
                            (question) => ({
                              ...question,
                              options: question.options.map((option) => ({
                                ...option,
                              })),
                            }),
                          )}
                          status="waiting"
                          locale={
                            snapshot.locale.startsWith("zh") ? "zh" : "en"
                          }
                          busy={busy}
                          onComplete={(answers) =>
                            act(
                              "respond",
                              selected,
                              JSON.stringify({ answers }),
                            )
                          }
                        />
                      ) : selected.body !== selected.title ? (
                        <p>{selected.body}</p>
                      ) : null}
                      {selected.kind === "approval" &&
                        selected.request?.detail && (
                          <pre>{selected.request.detail}</pre>
                        )}
                      {selected.kind === "approval" &&
                        selected.pending &&
                        !selected.checking && (
                          <div className="inbox-approval-actions">
                            <Button
                              size="small"
                              variant="primary"
                              disabled={busy}
                              onClick={() =>
                                void act("respond", selected, true)
                              }
                            >
                              {t.approve}
                            </Button>
                            <Button
                              size="small"
                              variant="outline"
                              disabled={busy}
                              onClick={() =>
                                void act("respond", selected, false)
                              }
                            >
                              {t.reject}
                            </Button>
                          </div>
                        )}
                    </InboxDetail>
                  )
                }
              />
            )}
          </div>
        </ManagementWorkspace>
      </UiProvider>
    </>
  );
}
