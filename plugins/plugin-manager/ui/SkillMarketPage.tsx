import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type {
  SkillMarketEntry,
  SkillMarketSnapshot,
  SkillMarketSource,
} from "@yomni/contracts/skills";
import { localizeMetadata } from "@yomni/contracts";
import { Button, Input, Select } from "@yomni/ui/primitives";
import {
  CollectionToolbar,
  CatalogCard,
  CatalogIcon,
} from "@yomni/ui/collection";
import { CardGrid } from "@yomni/ui/card";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";
import { SettingsPage } from "@yomni/ui/settings";
import { Tooltip } from "@yomni/ui/tooltip";
import {
  Check,
  Download,
  ExternalLink,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
} from "@yomni/ui/icons";
import { ExtensionIcon } from "./ExtensionVisuals";
import { SkillMarketStats } from "./SkillMarketStats";
import { skillOperationMessage, useSkillLibrary } from "./useSkillLibrary";

const sourcePreference = "yomni.plugin-manager.skill-market-source";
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
  onManage(): void;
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
  const [installing, setInstalling] = useState<string>();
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
  const existing = (entry: SkillMarketEntry) =>
    library.skills.find((item) => item.installSource === entry.source);
  const install = (entry: SkillMarketEntry) =>
    void perform(async () => {
      setInstalling(entry.id);
      try {
        const resolved = await client.resolve({ source: entry.source });
        if (resolved.plans?.length !== 1)
          throw new Error("Choose one unambiguous skill from the source");
        const plan = resolved.plans[0]!;
        const result = await client.install(plan.id, {
          activation: "disabled",
          ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
        });
        setInstalled({ id: result.skillId, name: plan.name });
      } finally {
        setInstalling(undefined);
      }
    });
  const action = (entry: SkillMarketEntry, compact = false) => {
    const item = existing(entry);
    if (compact) {
      const pending = installing === entry.id;
      const label = pending
        ? zh
          ? "正在安装…"
          : "Installing…"
        : item
          ? item.scopeEnabled
            ? zh
              ? "已安装"
              : "Installed"
            : zh
              ? "启用"
              : "Enable"
          : zh
            ? "安装"
            : "Install";
      return (
        <Tooltip content={label}>
          <Button
            size="icon"
            variant="quiet"
            aria-label={label}
            disabled={
              busy ||
              library.loading ||
              library.error !== undefined ||
              item?.scopeEnabled
            }
            onClick={() =>
              item
                ? void perform(() => client.setEnabled([item.id], true))
                : install(entry)
            }
          >
            {pending ? (
              <LoaderCircle size={14} className="skill-market-spinner" />
            ) : item?.scopeEnabled ? (
              <Check size={14} />
            ) : (
              <Plus size={14} />
            )}
          </Button>
        </Tooltip>
      );
    }
    return item ? (
      <Button
        size="small"
        variant="outline"
        disabled={busy || item.scopeEnabled}
        onClick={() => void perform(() => client.setEnabled([item.id], true))}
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
        onClick={() => install(entry)}
      >
        {installing === entry.id ? (
          zh ? (
            "正在安装…"
          ) : (
            "Installing…"
          )
        ) : (
          <>
            <Download size={14} />
            {zh ? "安装" : "Install"}
          </>
        )}
      </Button>
    );
  };
  const error = library.error ?? failure;
  const entries = (catalog?.entries ?? []).filter(
    (item) =>
      query.trim().length !== 1 ||
      `${item.name} ${item.description ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const detail = selected && localizeMetadata(selected, i18n.language);
  return (
    <SettingsPage
      width="wide"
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
        <div className="yomni-extension-detail skill-market-detail">
          <ExtensionDetailHeader
            title={detail.name}
            description={detail.description}
            icon={
              <CatalogIcon
                src={selected.iconUrl}
                fallback={<ExtensionIcon kind="skill" bare />}
              />
            }
            onBack={() => setSelected(undefined)}
            backLabel={zh ? "返回目录" : "Back"}
            metadata={
              selected.repositoryUrl ? (
                <a
                  href={selected.repositoryUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {selected.repository} <ExternalLink size={12} />
                </a>
              ) : (
                selected.repository
              )
            }
            actions={action(selected)}
          />
          <SkillMarketStats
            entry={selected}
            language={i18n.language}
            detailed
          />
          <div className="skill-market-detail-actions">
            <a href={selected.url} target="_blank" rel="noreferrer">
              {zh ? "查看市场详情" : "View in market"}{" "}
              <ExternalLink size={12} />
            </a>
            {existing(selected) && (
              <Button variant="quiet" size="small" onClick={onManage}>
                {zh ? "管理已安装" : "Manage installed"}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <CollectionToolbar
            layout="inline"
            className="extension-collection-toolbar"
            filters={filters}
            search={
              <div className="skill-market-search">
                <Input
                  label={zh ? "搜索技能" : "Search skills"}
                  hideLabel
                  leftIcon={<Search size={14} />}
                  placeholder={
                    zh ? "搜索技能名称或功能" : "Search skills or features"
                  }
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
                    setMarketSource(value);
                  }}
                />
              </div>
            }
          />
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
            density="compact"
            className="market-catalog-grid skill-market-grid"
            aria-busy={loading}
          >
            {entries.map((entry) => {
              const item = localizeMetadata(entry, i18n.language);
              return (
                <CatalogCard
                  key={entry.id}
                  id={`skill-market-${entry.id}`}
                  density="compact"
                  title={item.name}
                  description={item.description}
                  icon={
                    <CatalogIcon
                      src={entry.iconUrl}
                      fallback={<ExtensionIcon kind="skill" bare />}
                    />
                  }
                  metadata={
                    <SkillMarketStats entry={entry} language={i18n.language} />
                  }
                  action={action(entry, true)}
                  onOpen={() => setSelected(entry)}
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
            <DialogNotice>
              {zh
                ? "没有匹配的技能，请调整搜索或浏览精选。"
                : "No matching skills. Adjust the search or browse featured skills."}
            </DialogNotice>
          )}
        </>
      )}
    </SettingsPage>
  );
}
