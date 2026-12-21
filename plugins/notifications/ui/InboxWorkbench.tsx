import { presenterClient } from "./presenter-client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
import { Menu, type MenuItem } from "@yomni/ui/menu";
import {
  Inbox,
  MessageCircleQuestion,
  ShieldCheck,
  CircleCheck,
  CircleAlert,
  RefreshCw,
  Search,
  ListFilter,
  CheckCheck,
} from "@yomni/ui/icons";
import uiCss from "@yomni/ui/host-styles.css";
import css from "./inbox.css";
import { inboxItems, type InboxTab } from "./inbox-model";
import { needsAttention, snoozePresets } from "../shared/inbox-state";

const copy = {
  en: {
    title: "Inbox",
    now: "Needs attention",
    later: "Snoozed",
    history: "History",
    search: "Search inbox",
    filters: "Filters",
    requests: "Requests",
    updates: "Updates",
    kinds: {
      question: "Question",
      approval: "Approval",
      result: "Result",
      message: "Notification",
    },
    more: "More",
    moreActions: "More actions",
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
    noSnoozed: "No snoozed items",
    noMatches: "No matching items",
    clear: "Clear filters",
    pending: "Needs you",
    processed: "Handled",
    expired: "Ended",
    checking: "Checking request",
    snooze: "Snooze",
    resume: "Resume now",
    resumesAt: (time: string) => `Resumes ${time}`,
    presets: { "30m": "30 minutes", "1h": "1 hour", "1d": "1 day" },
    approve: "Approve once",
    reject: "Reject",
    cancel: "Cancel request",
    openFailed: "Couldn’t open the conversation. Check your projects, then refresh the Inbox.",
    failure:
      "The operation did not finish. Your item is still here. Refresh or open the conversation to continue.",
    loading: "Loading inbox",
  },
  zh: {
    title: "收件箱",
    now: "待关注",
    later: "稍后处理",
    history: "历史",
    search: "搜索收件箱",
    filters: "筛选",
    requests: "待处理请求",
    updates: "通知动态",
    kinds: {
      question: "问答",
      approval: "审批",
      result: "结果",
      message: "通知",
    },
    more: "更多",
    moreActions: "更多操作",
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
    noSnoozed: "暂无稍后处理的事项",
    noMatches: "没有匹配的事项",
    clear: "清除筛选",
    pending: "等待处理",
    processed: "已处理",
    expired: "已结束",
    checking: "正在核对请求",
    snooze: "稍后处理",
    resume: "立即恢复",
    resumesAt: (time: string) => `${time}恢复`,
    presets: { "30m": "30 分钟", "1h": "1 小时", "1d": "1 天" },
    approve: "允许一次",
    reject: "拒绝",
    cancel: "取消请求",
    openFailed: "无法打开对话。请检查所属项目是否仍可用，然后刷新收件箱。",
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

function subject(item: NotificationRecord) {
  return item.request?.questions?.[0]?.title || item.title;
}

function detailBody(item: NotificationRecord) {
  const heading = subject(item);
  if (item.body === item.title || item.body === heading) return "";
  if (item.kind === "question" && item.body.startsWith(heading + "\n")) {
    return item.body.slice(heading.length + 1);
  }
  return item.body;
}

export default function InboxWorkbench(props: PluginHostWorkbenchProps) {
  const [snapshot, setSnapshot] = useState(props.snapshot);
  const seed = useRef(data(props.snapshot) && props.active ? props.api : null);
  const [failed, setFailed] = useState(false);
  const [busyAction, setBusyAction] = useState<string>();
  const busy = busyAction !== undefined;
  const [error, setError] = useState<false | "open" | "action">(false);
  const [tab, setTab] = useState<InboxTab>("now");
  const [query, setQuery] = useState("");
  const [project, setProject] = useState("all");
  const [source, setSource] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterId = useId();
  const [selectedId, setSelectedId] = useState<string>();
  const [wide, setWide] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const selectedOnce = useRef(false);
  const selectedIndex = useRef(0);
  const moveFocusFrom = useRef<string | undefined>(undefined);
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
        .then(() => {
          if (!alive) return;
          if (seed.current !== props.api) void refresh();
          seed.current = null;
        })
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
  const inbox = data(snapshot);
  const items = inbox?.items ?? [];
  const shown = inboxItems(items, tab, query, project, source);
  const attentionCount = items.filter(
    (item) => item.pending && needsAttention(item),
  ).length;
  const selected = shown.find((item) => item.id === selectedId);
  const groups =
    tab === "now"
      ? [
          { label: t.requests, items: shown.filter((item) => item.pending) },
          { label: t.updates, items: shown.filter((item) => !item.pending) },
        ]
      : [{ label: t[tab], items: shown }];
  useEffect(() => {
    if (!body.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWide((entry?.contentRect.width ?? 0) > 760),
    );
    observer.observe(body.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!shown.length) {
      selectedOnce.current = false;
      return;
    }
    if (selectedId || selectedOnce.current || !body.current) return;
    // Select from the first snapshot before paint. ResizeObserver still
    // handles a hidden mount and subsequent changes to the split width.
    const split = body.current.getBoundingClientRect().width > 760;
    if (!split) return;
    selectedOnce.current = true;
    setWide(true);
    setSelectedId(shown[0]!.id);
  }, [wide, shown.length, selectedId, tab]);
  useEffect(() => {
    if (!selectedId || shown.some((item) => item.id === selectedId)) return;
    const next = shown[Math.min(selectedIndex.current, shown.length - 1)]?.id;
    if (moveFocusFrom.current !== selectedId) {
      setSelectedId(next);
      return;
    }
    moveFocusFrom.current = undefined;
    setSelectedId(wide ? next : undefined);
    requestAnimationFrame(() => {
      const target = next
        ? body.current?.querySelector<HTMLElement>(
            `[data-inbox-item="${next}"]`,
          )
        : body.current
            ?.closest(".inbox-workbench")
            ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      target?.focus();
    });
  }, [inbox?.revision, selectedId, tab, query, project, source, wide]);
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
    if (id === "snooze" || id === "resume") moveFocusFrom.current = item?.id;
    setBusyAction(id);
    setError(false);
    try {
      const next = await props.api.action(
        id,
        item
          ? JSON.stringify({
              id: item.id,
              version: item.version ?? 1,
              ...(id === "open" ? { clientId: presenterClient(document) } : {}),
              ...(value !== undefined ? { value } : {}),
            })
          : undefined,
      );
      if (mounted.current) accept(next);
      return true;
    } catch {
      moveFocusFrom.current = undefined;
      if (mounted.current) setError(id === "open" ? "open" : "action");
      return false;
    } finally {
      operation.current = false;
      if (mounted.current) setBusyAction(undefined);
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
  const open = (item: NotificationRecord) => act("open", item);
  const filterCount = Number(project !== "all") + Number(source !== "all");
  const hasConversation = !!selected?.target && "sessionId" in selected.target;
  const liveQuestions =
    selected?.kind === "question" && selected.pending && !selected.checking
      ? selected.request?.questions
      : undefined;
  const message = selected ? detailBody(selected) : "";
  const moreActions: MenuItem[] = [];
  if (selected) {
    if (hasConversation && selected.pending) {
      moreActions.push({ label: t.open, onSelect: () => void open(selected) });
    }
    if (!selected.pending && !selected.read) {
      moreActions.push({
        label: t.read,
        onSelect: () => void act("read", selected),
      });
    }
    if (
      selected.kind === "question" &&
      selected.pending &&
      !selected.checking
    ) {
      moreActions.push({
        label: t.cancel,
        onSelect: () => void act("respond", selected, null),
      });
    }
  }
  const date = new Intl.DateTimeFormat(snapshot.locale, {
    month: "short",
    day: "numeric",
  });
  const time = new Intl.DateTimeFormat(snapshot.locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  const dueDateTime = new Intl.DateTimeFormat(snapshot.locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const timestamp = new Intl.DateTimeFormat(snapshot.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const today = new Date().toDateString();
  const queueTime = (item: NotificationRecord) => {
    if (tab === "later" && item.snoozedUntil) {
      const due = new Date(item.snoozedUntil);
      return (due.toDateString() === today ? time : dueDateTime).format(due);
    }
    const created = new Date(item.createdAt);
    return (created.toDateString() === today ? time : date).format(created);
  };
  const toolbar = (
    <div className="inbox-queue-toolbar">
      <div className="inbox-queue-search">
        <Input
          hideLabel
          label={t.search}
          placeholder={t.search}
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && query) {
              event.stopPropagation();
              setQuery("");
            } else if (event.key === "Enter" && shown.length) {
              event.preventDefault();
              const first = body.current?.querySelector<HTMLButtonElement>("button[data-inbox-item]");
              first?.focus();
              first?.click();
            }
          }}
          leftIcon={<Search size={14} />}
        />
        <Tooltip content={t.filters}>
          <IconButton
            size="icon"
            variant="quiet"
            className="inbox-filter-toggle"
            aria-label={t.filters}
            aria-expanded={filtersOpen}
            aria-controls={filterId}
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <ListFilter size={16} />
            {filterCount > 0 && (
              <span className="inbox-filter-count">{filterCount}</span>
            )}
          </IconButton>
        </Tooltip>
      </div>
      <div id={filterId} className="inbox-queue-filters" hidden={!filtersOpen}>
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
      </div>
    </div>
  );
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
          title={t.title}
          className="inbox-workbench yomni-workbench-collection"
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
                  {...(attentionCount ? { count: attentionCount } : {})}
                >
                  {t.now}
                </TabsTrigger>
                <TabsTrigger value="later">{t.later}</TabsTrigger>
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
                  aria-busy={busyAction === "refresh" || undefined}
                  onClick={() => void act("refresh")}
                >
                  <RefreshCw size={15} />
                </IconButton>
              </Tooltip>
            </>
          }
        >
          {(error || failed) && (
            <DialogNotice tone="error">{error === "open" ? t.openFailed : t.failure}</DialogNotice>
          )}
          <div className="inbox-body" ref={body}>
            <InboxLayout
              toolbar={toolbar}
              list={
                !inbox || !shown.length ? (
                  <CollectionState
                    placement="centered"
                    icon={<Inbox size={24} />}
                    title={
                      !inbox
                        ? t.loading
                        : hasFilters
                          ? t.noMatches
                          : tab === "now"
                            ? t.empty
                            : tab === "later"
                              ? t.noSnoozed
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
                  groups
                    .filter((group) => group.items.length)
                    .map((group) => (
                      <InboxList
                        key={group.label}
                        label={group.label}
                        showLabel={tab === "now"}
                        items={group.items.map((item) => ({
                          id: item.id,
                          title: subject(item),
                          summary:
                            item.kind === "question" || item.body === item.title
                              ? undefined
                              : item.body,
                          meta: [item.projectLabel, item.sourceLabel]
                            .filter(Boolean)
                            .join(" · "),
                          time: queueTime(item),
                          pending: item.pending,
                          unread: !item.read && !item.pending,
                          status: item.checking ? t.checking : undefined,
                          icon: icon(item),
                        }))}
                        selectedId={selectedId}
                        onSelect={select}
                      />
                    ))
                )
              }
              detail={
                selected && (
                  <InboxDetail
                    key={selected.id}
                    icon={icon(selected)}
                    context={t.kinds[selected.kind ?? "message"]}
                    tools={
                      <>
                        {tab === "now" && !selected.checking && (
                          <Menu
                            label={t.snooze}
                            size="compact"
                            popupAlign="end"
                            disabled={busy}
                            triggerContent={t.snooze}
                            items={snoozePresets.map((preset) => ({
                              label: t.presets[preset],
                              onSelect: () =>
                                void act("snooze", selected, preset),
                            }))}
                          />
                        )}
                        {tab === "later" && (
                          <Button
                            size="small"
                            variant="quiet"
                            disabled={busy || selected.checking}
                            onClick={() => void act("resume", selected)}
                          >
                            {t.resume}
                          </Button>
                        )}
                        {moreActions.length > 0 && (
                          <Menu
                            size="compact"
                            label={t.moreActions}
                            triggerContent={t.more}
                            popupAlign="end"
                            items={moreActions}
                            disabled={busy}
                          />
                        )}
                      </>
                    }
                    title={
                      liveQuestions?.length ? undefined : subject(selected)
                    }
                    meta={[
                      selected.projectLabel,
                      selected.sourceLabel,
                      timestamp.format(new Date(selected.createdAt)),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    status={
                      tab === "later" && selected.snoozedUntil
                        ? t.resumesAt(
                            timestamp.format(new Date(selected.snoozedUntil)),
                          )
                        : label(selected)
                    }
                    onBack={() => {
                      setSelectedId(undefined);
                      requestAnimationFrame(() => {
                        body.current
                          ?.querySelector<HTMLElement>(
                            `[data-inbox-item="${CSS.escape(selected.id)}"]`,
                          )
                          ?.focus();
                      });
                    }}
                    backLabel={t.back}
                    actions={
                      hasConversation && !selected.pending ? (
                        <Button
                          size="small"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void open(selected)}
                        >
                          {t.open}
                        </Button>
                      ) : undefined
                    }
                  >
                    {liveQuestions?.length ? (
                      <QuestionInteraction
                        key={selected.id}
                        draftAnswer={(draftId, answer) => props.api.services.call("questionFiles", "draft", {draftId, ...(answer ? {answer} : {})})}
                        pickAttachments={(draftId) => props.api.services.call("questionFiles", "pick", {draftId})}
                        variant="embedded"
                        questions={liveQuestions.map((question) => ({
                          ...question,
                          options: question.options.map((option) => ({
                            ...option,
                          })),
                        }))}
                        status="waiting"
                        locale={snapshot.locale.startsWith("zh") ? "zh" : "en"}
                        busy={busy}
                        onComplete={(answers) =>
                          act("respond", selected, JSON.stringify({ answers }))
                        }
                      />
                    ) : message ? (
                      <p>{message}</p>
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
                            onClick={() => void act("respond", selected, true)}
                          >
                            {t.approve}
                          </Button>
                          <Button
                            size="small"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void act("respond", selected, false)}
                          >
                            {t.reject}
                          </Button>
                        </div>
                      )}
                  </InboxDetail>
                )
              }
            />
          </div>
        </ManagementWorkspace>
      </UiProvider>
    </>
  );
}
