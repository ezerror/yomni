import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  SkillInstallPlanPreview,
  SkillMarketEntry,
  SkillMarketSnapshot,
  SkillMarketSource,
} from "@yomni/contracts/skills";
import { localizeMetadata } from "@yomni/contracts";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { CollectionToolbar, CatalogCard } from "@yomni/ui/collection";
import { CardGrid } from "@yomni/ui/card";
import { Dialog, DialogNotice, DialogSection } from "@yomni/ui/dialog";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { SettingsPage } from "@yomni/ui/settings";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  ArrowDownUp,
  Download,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  Search,
} from "@yomni/ui/icons";
import {
  SkillCover,
  SkillStatus,
  SkillInstructions,
} from "./SkillPresentation";
import { CatalogViewSwitch, useCatalogPreferences } from "./CatalogBrowser";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { marketColumns } from "./market-catalog";
import { SkillMarketStats } from "./SkillMarketStats";
import { skillOperationMessage, useSkillLibrary } from "./useSkillLibrary";

const sourcePreference = "yomni.plugin-manager.skill-market-source";
type ReviewedSkill = SkillInstallPlanPreview & {
  contents: NonNullable<SkillInstallPlanPreview["contents"]>;
};
type SkillReview = { entry: SkillMarketEntry } & (
  | { status: "loading" }
  | { status: "ready" | "installing"; plan: ReviewedSkill }
  | { status: "failed"; error: unknown }
);

function savedMarketSource(): SkillMarketSource {
  try {
    return localStorage.getItem(sourcePreference) === "skillhub"
      ? "skillhub"
      : "skills.sh";
  } catch {
    return "skills.sh";
  }
}

export function SkillMarketPage({
  filters,
  actionsHost,
  onManage,
}: {
  filters: ReactNode;
  actionsHost: HTMLDivElement | null;
  onManage(id: string): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const library = useSkillLibrary();
  const { client, perform, busy } = library;
  const [query, setQuery] = useState("");
  const [marketSource, setMarketSource] =
    useState<SkillMarketSource>(savedMarketSource);
  const [catalog, setCatalog] = useState<SkillMarketSnapshot>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const request = useRef<AbortController | null>(null);
  const [failure, setFailure] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<SkillMarketEntry>();
  const [installed, setInstalled] = useState<{ id: string; name: string }>();
  const [review, setReview] = useState<SkillReview>();
  const reviewRequest = useRef<AbortController | null>(null);
  useEffect(() => () => reviewRequest.current?.abort(), []);
  useEffect(() => {
    try {
      localStorage.setItem(sourcePreference, marketSource);
    } catch (cause) {
      console.warn("Could not remember the skill market source", cause);
    }
  }, [marketSource]);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setLoadingMore(false);
    setFailure(undefined);
    // Clear the previous query immediately: results must never be installed under a different search.
    setCatalog(undefined);
    const search = query.trim().length >= 2 ? query.trim() : "";
    const timer = setTimeout(
      () => {
        void client
          .withScope({ signal: controller.signal })
          .market(
            search,
            !search && !featuredOnly ? 0 : undefined,
            marketSource,
          )
          .then((value) => {
            if (!controller.signal.aborted) setCatalog(value);
          })
          .catch((cause) => {
            if (!controller.signal.aborted) {
              console.warn("Skill market search failed", cause);
              setFailure(cause);
            }
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      search ? 300 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [client, query, revision, featuredOnly, marketSource]);
  const loadMore = async () => {
    const controller = request.current;
    if (loadingMore || !controller || catalog?.nextPage === undefined) return;
    setLoadingMore(true);
    setFailure(undefined);
    try {
      const next = await client
        .withScope({ signal: controller.signal })
        .market(
          query.trim().length >= 2 ? query.trim() : "",
          catalog.nextPage,
          marketSource,
        );
      if (!controller.signal.aborted)
        setCatalog((previous) => {
          const seen = new Set(previous?.entries.map((item) => item.id));
          return {
            ...next,
            entries: [
              ...(previous?.entries ?? []),
              ...next.entries.filter((item) => !seen.has(item.id)),
            ],
          };
        });
    } catch (cause) {
      if (!controller.signal.aborted) setFailure(cause);
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  };
  const installedBySource = new Map(
    library.skills
      .filter((item) => item.installSource)
      .map((item) => [item.installSource, item]),
  );
  const existing = (entry: SkillMarketEntry) =>
    installedBySource.get(entry.source);
  const prepareReview = async (entry: SkillMarketEntry) => {
    reviewRequest.current?.abort();
    const controller = new AbortController();
    reviewRequest.current = controller;
    setReview({ entry, status: "loading" });
    try {
      const scoped = client.withScope({ signal: controller.signal });
      const resolved = await scoped.resolve({ source: entry.source });
      if (resolved.plans?.length !== 1)
        throw new Error("Choose one unambiguous skill from the source");
      const plan = resolved.plans[0]!;
      const preview = await scoped.preview(plan.id, true);
      if (
        preview.id !== plan.id ||
        preview.hash !== plan.hash ||
        !preview.contents
      )
        throw new Error("The skill installation preview is unavailable");
      if (!controller.signal.aborted)
        setReview({
          entry,
          status: "ready",
          plan: { ...preview, contents: preview.contents },
        });
    } catch (error) {
      if (!controller.signal.aborted)
        setReview({ entry, status: "failed", error });
    }
  };
  const closeReview = () => {
    if (review?.status === "installing") return;
    reviewRequest.current?.abort();
    reviewRequest.current = null;
    setReview(undefined);
  };
  const confirmInstall = () => {
    if (review?.status !== "ready" || busy) return;
    const { entry, plan } = review;
    const controller = reviewRequest.current;
    setReview({ entry, plan, status: "installing" });
    void perform(async () => {
      try {
        const result = await client.install(plan.id, {
          activation: "disabled",
          ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
        });
        if (controller?.signal.aborted) return;
        reviewRequest.current = null;
        setReview(undefined);
        setInstalled({ id: result.skillId, name: plan.name });
      } catch (error) {
        if (!controller?.signal.aborted)
          setReview({ entry, status: "failed", error });
      }
    });
  };
  const { list, alphabetical, setAlphabetical } = useCatalogPreferences();
  const [filter, setFilter] = useState("all");
  const container = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [columnCount, setColumnCount] = useState(4);
  const columns = list ? 1 : columnCount;
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const resize = () => setColumnCount(marketColumns(element.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [selected]);
  const returnTo = useRef<{ id: string; scroll: number } | null>(null);
  const detailPane = useRef<HTMLDivElement>(null);
  const open = (item: SkillMarketEntry) => {
    const pane = container.current?.closest(".plugins-workbench");
    if (pane) {
      returnTo.current = { id: item.id, scroll: pane.scrollTop };
      pane.scrollTop = 0;
    }
    // Keep the original metadata for subsequent language changes.
    setSelected(catalog?.entries.find((entry) => entry.id === item.id) ?? item);
  };
  useLayoutEffect(() => {
    if (selected) {
      const pane = detailPane.current?.closest(".plugins-workbench");
      if (pane) pane.scrollTop = 0;
      detailPane.current
        ?.querySelector<HTMLButtonElement>(".yomni-extension-back")
        ?.focus({ preventScroll: true });
      return;
    }
    const target = returnTo.current;
    if (
      !target ||
      !container.current ||
      marketColumns(container.current.clientWidth) !== columnCount
    )
      return;
    const pane = container.current.closest(".plugins-workbench");
    if (pane) pane.scrollTop = target.scroll;
    const card = container.current.querySelector(
      "#" + CSS.escape("skill-market-" + target.id),
    );
    card
      ?.querySelector<HTMLButtonElement>(".yomni-catalog-card-open")
      ?.focus({ preventScroll: true });
    returnTo.current = null;
  }, [selected, columnCount]);
  const action = (entry: SkillMarketEntry) => {
    const item = existing(entry);
    return item ? (
      <Button
        size="small"
        variant="outline"
        disabled={busy || Boolean(item.unavailableReason)}
        onClick={() =>
          item.scopeEnabled
            ? onManage(item.id)
            : void perform(() => client.setEnabled([item.id], true))
        }
      >
        {item.scopeEnabled
          ? zh
            ? "已安装"
            : "Installed"
          : zh
            ? "启用"
            : "Enable"}
      </Button>
    ) : (
      <Button
        size="small"
        variant="outline"
        disabled={busy || library.loading || library.error !== undefined}
        onClick={() => void prepareReview(entry)}
      >
        {zh ? "预览并安装" : "Preview and install"}
      </Button>
    );
  };
  const error = library.error ?? failure;
  const term = query.trim().toLowerCase();
  const results = (catalog?.entries ?? [])
    .map((entry) => localizeMetadata(entry, i18n.language))
    .filter(
      (item) =>
        term.length !== 1 ||
        [item.name, item.description, item.repository]
          .join(" ")
          .toLowerCase()
          .includes(term),
    );
  const installedCount = results.filter(existing).length;
  const entries = results.filter(
    (item) =>
      filter === "all" || (filter === "installed") === Boolean(existing(item)),
  );
  if (alphabetical) {
    const collator = new Intl.Collator(i18n.language, {
      numeric: true,
      sensitivity: "base",
    });
    entries.sort((a, b) => collator.compare(a.name, b.name));
  }
  const detail = selected && localizeMetadata(selected, i18n.language);
  const local = selected && existing(selected);
  const related = selected?.repositoryUrl
    ? results
        .filter(
          (entry) =>
            entry.repositoryUrl === selected.repositoryUrl &&
            entry.id !== selected.id &&
            entry.source !== selected.source,
        )
        .slice(0, 3)
    : [];
  return (
    <SettingsPage
      className="extension-manager skill-market"
      title={zh ? "技能市场" : "Skill market"}
    >
      {actionsHost &&
        !selected &&
        createPortal(
          <Tooltip content={zh ? "刷新目录" : "Refresh catalog"}>
            <Button
              variant="quiet"
              size="icon"
              aria-label={zh ? "刷新目录" : "Refresh catalog"}
              disabled={loading || loadingMore || busy}
              aria-busy={loading || undefined}
              onClick={() => {
                setFeaturedOnly(false);
                setRevision((value) => value + 1);
                void perform(library.refresh);
              }}
            >
              <RefreshCw size={14} />
            </Button>
          </Tooltip>,
          actionsHost,
        )}
      {error !== undefined && (
        <DialogNotice tone="error">
          {skillOperationMessage(error, zh)}{" "}
          <Button
            size="small"
            variant="quiet"
            disabled={busy}
            onClick={() => {
              setFeaturedOnly(false);
              setRevision((value) => value + 1);
              void perform(library.refresh);
            }}
          >
            {zh ? "重试" : "Retry"}
          </Button>
          {query && (
            <Button
              size="small"
              variant="quiet"
              onClick={() => {
                setFeaturedOnly(true);
                setQuery("");
              }}
            >
              {zh ? "浏览精选" : "Browse featured"}
            </Button>
          )}
        </DialogNotice>
      )}
      {review && (
        <Dialog
          open
          size="wide"
          title={zh ? "预览技能安装" : "Review skill installation"}
          description={"plan" in review ? review.plan.name : review.entry.name}
          className="skill-install-review"
          icon={<Download size={20} />}
          onOpenChange={(open) => {
            if (!open) closeReview();
          }}
          footer={
            <>
              <Button
                variant="quiet"
                autoFocus
                disabled={review.status === "installing"}
                onClick={closeReview}
              >
                {zh ? "取消" : "Cancel"}
              </Button>
              {review.status === "failed" ? (
                <Button
                  variant="primary"
                  onClick={() => void prepareReview(review.entry)}
                >
                  {zh ? "重新获取预览" : "Reload preview"}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={review.status !== "ready" || busy}
                  onClick={confirmInstall}
                >
                  {review.status === "installing"
                    ? zh
                      ? "正在安装…"
                      : "Installing…"
                    : zh
                      ? "确认安装"
                      : "Confirm install"}
                </Button>
              )}
            </>
          }
        >
          {review.status === "loading" && (
            <div role="status" className="skill-market-loading">
              <LoaderCircle
                size={14}
                className="skill-market-spinner"
                aria-hidden="true"
              />
              {zh ? "正在获取预览…" : "Preparing preview…"}
            </div>
          )}
          {review.status === "failed" && (
            <DialogNotice tone="error">
              {/skill install plan expired/i.test(String(review.error))
                ? zh
                  ? "预览已过期，请重新获取并确认。"
                  : "This preview expired. Reload it before confirming."
                : skillOperationMessage(review.error, zh)}
            </DialogNotice>
          )}
          {"plan" in review && (
            <>
              <DialogSection title={zh ? "技能来源" : "Source"}>
                <code>{review.plan.source}</code>
              </DialogSection>
              <DialogSection title={zh ? "包含的文件" : "Included files"}>
                <ul className="skill-install-files">
                  {review.plan.contents.files.map((path) => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              </DialogSection>
              <DialogSection title="SKILL.md">
                <pre className="skill-install-document">
                  {review.plan.contents.skillMarkdown}
                </pre>
              </DialogSection>
            </>
          )}
        </Dialog>
      )}
      {installed && (
        <Dialog
          open
          title={zh ? "技能安装完成" : "Skill installed"}
          description={installed.name}
          children={
            zh
              ? "启用后，可在所有会话中使用此技能。"
              : "Enable this skill to make it available in all conversations."
          }
          onOpenChange={(open) => {
            if (!open && !busy) setInstalled(undefined);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setInstalled(undefined)}
              >
                {zh ? "暂不开启" : "Not now"}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await client.setEnabled([installed.id], true);
                    setInstalled(undefined);
                  })
                }
              >
                {zh ? "立即启用" : "Enable now"}
              </Button>
            </>
          }
        />
      )}
      {selected && detail ? (
        <div
          ref={detailPane}
          className="yomni-extension-detail skill-market-detail"
          data-with-cover
        >
          <ExtensionDetailHeader
            title={detail.name}
            description={detail.description}
            icon={<SkillCover item={detail} />}
            onBack={() => setSelected(undefined)}
            backLabel={zh ? "返回目录" : "Back to catalog"}
            metadata={
              <>
                {local && <SkillStatus item={local} />}
                <SkillMarketStats
                  entry={selected}
                  language={i18n.language}
                  detailed
                />
              </>
            }
            actions={
              local ? (
                <Button
                  size="small"
                  variant="outline"
                  onClick={() => onManage(local.id)}
                >
                  {zh ? "管理已安装" : "Manage installed"}
                </Button>
              ) : (
                action(selected)
              )
            }
          />
          <dl className="skill-facts">
            <div>
              <dt>{zh ? "发布来源" : "Publisher"}</dt>
              <dd>
                {selected.repositoryUrl ? (
                  <a
                    href={selected.repositoryUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {selected.repository} <ExternalLink size={12} />
                  </a>
                ) : (
                  selected.repository
                )}
              </dd>
            </div>
            <div>
              <dt>{zh ? "技能市场" : "Marketplace"}</dt>
              <dd>
                <a href={selected.url} target="_blank" rel="noreferrer">
                  {zh ? "查看市场详情" : "View in market"}{" "}
                  <ExternalLink size={12} />
                </a>
              </dd>
            </div>
          </dl>
          {local && (
            <SkillInstructions
              key={JSON.stringify([local.id, local.revision, local.enabled])}
              item={local}
              client={client}
            />
          )}
          {!!related.length && (
            <section className="skill-related">
              <h3>{zh ? "同一仓库的其他技能" : "More from this repository"}</h3>
              {related.map((item) => (
                <CatalogCard
                  key={item.id}
                  layout="row"
                  title={item.name}
                  icon={<SkillCover item={item} />}
                  description={item.description}
                  onOpen={() => open(item)}
                />
              ))}
            </section>
          )}
        </div>
      ) : (
        <div
          className="market-browser skill-browser"
          ref={container}
          onKeyDown={(event) => {
            if (
              event.defaultPrevented ||
              event.nativeEvent.isComposing ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey
            )
              return;
            const target = event.target as HTMLElement;
            if (
              target.closest(
                'input,textarea,[role="tablist"],[role="combobox"],[role="listbox"]',
              )
            )
              return;
            if (event.key === "/") {
              event.preventDefault();
              searchInput.current?.focus();
              searchInput.current?.select();
              return;
            }
            if (!target.matches(".yomni-catalog-card-open")) return;
            const offset = {
              ArrowLeft: -1,
              ArrowRight: 1,
              ArrowUp: -columns,
              ArrowDown: columns,
            }[event.key];
            if (offset === undefined) return;
            event.preventDefault();
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                ".yomni-catalog-card-open",
              ),
            );
            buttons[buttons.indexOf(target) + offset]?.focus();
          }}
        >
          <CollectionToolbar
            layout="inline"
            className="extension-collection-toolbar"
            filters={filters}
            search={
              <div className="skill-market-search">
                <Input
                  ref={searchInput}
                  label={zh ? "搜索技能" : "Search skills"}
                  hideLabel
                  leftIcon={<Search size={14} />}
                  placeholder={
                    zh ? "搜索技能名称或功能" : "Search skills or features"
                  }
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "ArrowDown" && entries.length) {
                      event.preventDefault();
                      container.current
                        ?.querySelector<HTMLElement>(".yomni-catalog-card-open")
                        ?.focus();
                    }
                    if (event.key === "Escape" && query) {
                      event.stopPropagation();
                      event.preventDefault();
                      setQuery("");
                      setFeaturedOnly(false);
                    }
                    if (event.key === "Enter" && !loading && entries[0]) {
                      event.preventDefault();
                      open(entries[0]);
                    }
                  }}
                  value={query}
                  onChange={(value) => {
                    setFeaturedOnly(false);
                    setQuery(value);
                  }}
                  maxLength={200}
                />
                <Select
                  label={zh ? "技能市场源" : "Skill market source"}
                  width="compact"
                  value={marketSource}
                  disabled={busy}
                  options={[
                    { value: "skills.sh", label: "Skills.sh" },
                    { value: "skillhub", label: "SkillHub" },
                  ]}
                  onValueChange={(value) => {
                    if (value !== "skills.sh" && value !== "skillhub") return;
                    request.current?.abort();
                    setCatalog(undefined);
                    setSelected(undefined);
                    setFeaturedOnly(false);
                    setFilter("all");
                    setMarketSource(value);
                  }}
                />
              </div>
            }
            actions={<CatalogViewSwitch />}
          />
          <div className="market-toolbar">
            <Tabs
              variant="underline"
              size="small"
              value={filter}
              onValueChange={setFilter}
            >
              <TabsList aria-label={zh ? "安装状态" : "Installation status"}>
                <TabsTrigger value="all" count={results.length}>
                  {zh ? "全部" : "All"}
                </TabsTrigger>
                <TabsTrigger
                  value="available"
                  count={results.length - installedCount}
                >
                  {zh ? "未安装" : "Not installed"}
                </TabsTrigger>
                <TabsTrigger value="installed" count={installedCount}>
                  {zh ? "已安装" : "Installed"}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              size="small"
              variant="quiet"
              aria-pressed={alphabetical}
              onClick={() => setAlphabetical(!alphabetical)}
            >
              <ArrowDownUp size={14} />
              {alphabetical
                ? zh
                  ? "名称排序"
                  : "Name"
                : zh
                  ? "默认顺序"
                  : "Default order"}
            </Button>
          </div>
          {!loading &&
            catalog?.source === "featured" &&
            !featuredOnly &&
            query.trim().length < 2 && (
              <DialogNotice>
                {zh
                  ? "在线目录暂不可用，当前显示精选技能。"
                  : "The online directory is unavailable. Showing featured skills."}{" "}
                <Button
                  size="small"
                  variant="quiet"
                  onClick={() => setRevision((value) => value + 1)}
                >
                  {zh ? "重试" : "Retry"}
                </Button>
              </DialogNotice>
            )}
          {loading && (
            <div role="status" className="skill-market-loading">
              {zh ? "正在加载技能…" : "Loading skills…"}
            </div>
          )}
          <CardGrid
            className="market-catalog-grid skill-market-grid"
            aria-busy={loading}
            style={{
              gridTemplateColumns: "repeat(" + columns + ", minmax(0,1fr))",
            }}
          >
            {entries.map((item) => {
              const cover = <SkillCover item={item} />;
              return (
                <CatalogCard
                  key={item.id}
                  id={`skill-market-${item.id}`}
                  layout={list ? "row" : "cover"}
                  title={item.name}
                  description={item.description}
                  byline={item.repository}
                  cover={cover}
                  icon={cover}
                  metadata={
                    <SkillMarketStats entry={item} language={i18n.language} />
                  }
                  action={action(item)}
                  onOpen={() => open(item)}
                />
              );
            })}
          </CardGrid>
          {catalog?.nextPage !== undefined && (
            <div className="skill-market-more">
              <Button
                size="small"
                variant="outline"
                disabled={loadingMore || busy}
                onClick={() => void loadMore()}
              >
                {loadingMore
                  ? zh
                    ? "正在加载…"
                    : "Loading…"
                  : zh
                    ? "加载更多"
                    : "Load more"}
              </Button>
            </div>
          )}
          {!loading && !error && !entries.length && (
            <div className="catalog-empty" role="status">
              <Search size={22} />
              {zh
                ? "没有匹配的技能，请调整搜索或筛选条件。"
                : "No matches. Try another search or filter."}
            </div>
          )}
        </div>
      )}
    </SettingsPage>
  );
}
