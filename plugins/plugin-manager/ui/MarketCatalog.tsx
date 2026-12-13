import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginMarketEntry,
  type PluginStatus,
} from "@yomni/contracts";
import { CardGrid } from "@yomni/ui/card";
import { CatalogCard, CollectionToolbar } from "@yomni/ui/collection";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  Package,
  Search,
  Sparkles,
} from "@yomni/ui/icons";
import { Button, Input } from "@yomni/ui/primitives";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { Tooltip } from "@yomni/ui/tooltip";
import { extensionPoints } from "./ExtensionPoints";
import { ExtensionIcon } from "./ExtensionVisuals";
import { MarketLocations } from "./MarketLocations";
import { MarketCover } from "./MarketCover";
import {
  marketCategory,
  marketColumns,
  marketOrder,
  marketPageSize,
} from "./market-catalog";

interface MarketCatalogProps {
  entries: readonly PluginMarketEntry[];
  installed: readonly PluginStatus[];
  updates: boolean;
  pendingCount: number;
  loading: boolean;
  extensionFilter?: ReactNode;
  selected: PluginMarketEntry | undefined;
  onSelect(entry?: PluginMarketEntry): void;
  action(entry: PluginMarketEntry, compact?: boolean): ReactNode;
  progress(id: string): ReactNode;
  children?: ReactNode;
}

export function MarketCatalog({
  entries,
  installed,
  updates,
  pendingCount,
  loading,
  extensionFilter,
  selected,
  onSelect,
  action,
  progress,
  children,
}: MarketCatalogProps) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const zh = lang.startsWith("zh");
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState<string>();
  const [category, setCategory] = useState("");
  const [list, setList] = useState(false);
  const [alphabetical, setAlphabetical] = useState(false);
  const [page, setPage] = useState(0);
  const [columns, setColumns] = useState(4);
  const browser = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selectedId = selected?.manifest.id;
  const selectedManifest =
    selected && localizeMetadata(selected.manifest, lang);
  useLayoutEffect(() => {
    const root = browser.current!;
    const resize = () => setColumns(marketColumns(root.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (detail.current?.parentElement)
      detail.current.parentElement.scrollTop = 0;
  }, [selectedId]);

  const catalog = useMemo(
    () =>
      entries.map((entry) => {
        const manifest = localizeMetadata(entry.manifest, lang);
        const points = extensionPoints(manifest);
        const group =
          manifest.category === "developer"
            ? "development"
            : (manifest.category ?? "");
        const label = marketCategory(group, zh);
        const searchable = [
          manifest.id,
          manifest.name,
          manifest.description,
          manifest.author,
          manifest.category,
          label,
          ...points.map((p) => (zh ? p.cn : p.en)),
        ]
          .join(" ")
          .toLowerCase();
        return { entry, manifest, points, group, label, searchable };
      }),
    [entries, lang, zh],
  );
  const term = query.trim().toLowerCase();
  const { counts, matched } = useMemo(() => {
    const counts = new Map<string, number>(
      catalog.map((item) => ["-" + item.group, 0]),
    );
    const matched = catalog.filter((item) =>
      location
        ? item.points.some((point) => point.id === location)
        : item.searchable.includes(term),
    );
    for (const { group } of matched) {
      const key = "-" + group;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return { matched, counts };
  }, [catalog, term, location]);
  const active = counts.has(category) ? category : "";
  const { ordered, featured } = useMemo(() => {
    const results = matched.filter(
      (item) => !active || "-" + item.group === active,
    );
    if (alphabetical) {
      const collator = new Intl.Collator(lang, {
        numeric: true,
        sensitivity: "base",
      });
      results.sort((a, b) =>
        collator.compare(a.manifest.name, b.manifest.name),
      );
    }
    const highlight = !updates && !term && !active && !alphabetical;
    return marketOrder(results, highlight ? 4 : 0);
  }, [matched, active, alphabetical, updates, term, lang]);
  const pageCount = Math.ceil(ordered.length / marketPageSize);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  const start = current * marketPageSize;
  const visible = ordered.slice(start, start + marketPageSize);
  const split = !list && !current ? Math.min(columns, featured) : 0;
  const index = selectedId
    ? ordered.findIndex(({ manifest }) => manifest.id === selectedId)
    : -1;
  const move = (offset: number) => {
    const target = ordered[index + offset];
    if (target && index >= 0) {
      setPage(Math.floor((index + offset) / marketPageSize));
      onSelect(target.entry);
    }
  };
  const changePage = (next: number) => {
    setPage(next);
    browser.current?.scrollIntoView({ block: "start" });
  };
  const cardButtons = () =>
    Array.from(
      browser.current?.querySelectorAll<HTMLButtonElement>(
        ".yomni-catalog-card-open",
      ) ?? [],
    );
  const focusCard = (target: number) => {
    if (target < 0 || target >= ordered.length) return;
    const nextPage = Math.floor(target / marketPageSize);
    if (current !== nextPage) setPage(nextPage);
    requestAnimationFrame(() =>
      cardButtons()[target % marketPageSize]?.focus(),
    );
  };
  const installedById = useMemo(
    () => new Map(installed.map((item) => [item.manifest.id, item])),
    [installed],
  );

  const renderGrid = (items: typeof visible) => (
    <CardGrid
      className="market-catalog-grid"
      style={{
        gridTemplateColumns:
          "repeat(" + (list ? 1 : columns) + ", minmax(0, 1fr))",
      }}
    >
      {items.map(({ entry, manifest, points, label }) => {
        const item = installedById.get(manifest.id);
        const location =
          points.find(
            (point) =>
              point.id !== "yomni.ui.settings" &&
              point.id !== "yomni.host.inject",
          ) ?? points[0];
        const Icon = location?.Icon ?? Package;
        const author = manifest.author || label;
        return (
          <CatalogCard
            key={manifest.id}
            layout={list ? "row" : "cover"}
            title={manifest.name}
            byline={
              item?.origin === "bundled"
                ? author + (zh ? " · 内置" : " · Built-in")
                : author
            }
            description={manifest.description}
            icon={
              <ExtensionIcon
                kind={manifest.kind === "skill" ? "skill" : "plugin"}
                bare
                icon={manifest.icon}
              />
            }
            cover={
              <MarketCover
                manifest={manifest}
                installedBanner={item?.manifest.banner}
              />
            }
            metadata={
              <span className="market-location">
                <Icon size={14} />
                <span>
                  {location ? (zh ? location.cn : location.en) : label}
                </span>
                {points.length > 1 && <small>+{points.length - 1}</small>}
              </span>
            }
            action={action(entry, true)}
            onOpen={() => onSelect(entry)}
          >
            {progress(manifest.id)}
          </CatalogCard>
        );
      })}
    </CardGrid>
  );
  const navButton = (
    label: string,
    next: boolean,
    disabled: boolean,
    onClick: () => void,
  ) => (
    <Tooltip content={label}>
      <Button
        size="icon"
        variant="quiet"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        {next ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
      </Button>
    </Tooltip>
  );

  return (
    <div
      className="market-browser"
      ref={browser}
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.nativeEvent.isComposing
        )
          return;
        const target = event.target as HTMLElement;
        if (target === search.current) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setLocation(undefined);
            setQuery("");
            setPage(0);
          } else if (visible[0] && ["Enter", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            if (event.key === "Enter") onSelect(visible[0].entry);
            else focusCard(start);
          }
          return;
        }
        if (
          target.closest(
            "input, textarea, [contenteditable=true], [role=tablist]",
          )
        )
          return;
        if (selected) {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(event.key === "ArrowLeft" ? -1 : 1);
          }
          return;
        }
        if (event.key === "/") {
          event.preventDefault();
          search.current?.focus();
          search.current?.select();
          return;
        }
        if (!target.matches(".yomni-catalog-card-open")) return;
        const step = list ? 1 : columns;
        const offset = new Map([
          ["ArrowLeft", -1],
          ["ArrowRight", 1],
          ["ArrowUp", -step],
          ["ArrowDown", step],
        ]).get(event.key);
        if (offset) {
          event.preventDefault();
          focusCard(
            start + cardButtons().indexOf(target as HTMLButtonElement) + offset,
          );
        }
      }}
    >
      <CollectionToolbar
        layout="inline"
        filters={extensionFilter}
        search={
          <Input
            ref={search}
            label={zh ? "搜索市场" : "Search market"}
            hideLabel
            leftIcon={<Search size={15} />}
            placeholder={
              zh
                ? "搜索插件、用途或作者"
                : "Search plugins, features or authors"
            }
            value={query}
            onChange={(value) => {
              setLocation(undefined);
              setQuery(value);
              setPage(0);
            }}
          />
        }
        actions={
          <div className="market-view-switch">
            {[false, true].map((row) => {
              const label = row
                ? zh
                  ? "列表视图"
                  : "List view"
                : zh
                  ? "网格视图"
                  : "Grid view";
              const Icon = row ? List : LayoutGrid;
              return (
                <Tooltip key={label} content={label}>
                  <Button
                    variant="quiet"
                    size="icon"
                    aria-label={label}
                    aria-pressed={list === row}
                    onClick={() => setList(row)}
                  >
                    <Icon size={15} />
                  </Button>
                </Tooltip>
              );
            })}
          </div>
        }
      />
      <div className="market-toolbar">
        <Tabs
          variant="underline"
          size="small"
          value={active || "all"}
          onValueChange={(value) => {
            setCategory(value === "all" ? "" : value);
            setPage(0);
          }}
        >
          <TabsList aria-label={zh ? "插件分类" : "Category"}>
            <TabsTrigger value="all">
              {zh ? "全部" : "All"} <small>{matched.length}</small>
            </TabsTrigger>
            {[...counts].map(([key, count]) => (
              <TabsTrigger key={key} value={key}>
                {marketCategory(key.slice(1), zh)} <small>{count}</small>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <Button
          variant="quiet"
          size="small"
          aria-pressed={alphabetical}
          onClick={() => {
            setAlphabetical(!alphabetical);
            setPage(0);
          }}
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
      {updates && (
        <p className="market-count">
          {zh
            ? ordered.length + " 个可下载更新 · " + pendingCount + " 个待应用"
            : ordered.length +
              " available updates · " +
              pendingCount +
              " ready to apply"}
        </p>
      )}
      {split > 0 && (
        <>
          <h3 className="market-section">
            <Sparkles size={14} />
            {zh ? "精选插件" : "Featured plugins"}
          </h3>
          {renderGrid(visible.slice(0, split))}
          <h3 className="market-section">
            {zh ? "更多插件" : "More plugins"}{" "}
            <small>{ordered.length - split}</small>
          </h3>
        </>
      )}
      {visible.length > split && renderGrid(visible.slice(split))}
      {pageCount > 1 && (
        <div className="market-pagination">
          {navButton(
            zh ? "上一页" : "Previous page",
            false,
            current === 0,
            () => changePage(current - 1),
          )}
          <span aria-live="polite">
            {current + 1} / {pageCount}
          </span>
          {navButton(
            zh ? "下一页" : "Next page",
            true,
            current + 1 === pageCount,
            () => changePage(current + 1),
          )}
        </div>
      )}
      {!visible.length &&
        (loading ? (
          <div className="market-loading" role="status">
            {zh ? "正在获取…" : "Loading…"}
          </div>
        ) : (
          <DialogNotice>
            <Package size={18} />
            {term || active
              ? zh
                ? "没有匹配的插件，请调整搜索或分类。"
                : "No matches. Try another search or category."
              : updates
                ? pendingCount
                  ? zh
                    ? "重启后应用已下载的更新。"
                    : "Restart to apply downloaded updates."
                  : zh
                    ? "暂无可下载更新。"
                    : "No updates available."
                : zh
                  ? "暂无插件，请刷新目录或添加插件来源。"
                  : "No plugins found. Refresh the catalog or add a source."}
          </DialogNotice>
        ))}
      {selected && selectedManifest && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              onSelect();
              focusCard(index);
            }
          }}
          title={zh ? "插件详情" : "Plugin details"}
          icon={<Package size={16} />}
          className="market-detail"
          size="wide"
          footerStart={
            index >= 0 &&
            ordered.length > 1 && (
              <>
                {navButton(
                  zh ? "上一个插件" : "Previous plugin",
                  false,
                  index === 0,
                  () => move(-1),
                )}
                <span className="market-detail-count">
                  {index + 1} / {ordered.length}
                </span>
                {navButton(
                  zh ? "下一个插件" : "Next plugin",
                  true,
                  index + 1 === ordered.length,
                  () => move(1),
                )}
              </>
            )
          }
          footer={action(selected)}
        >
          <div ref={detail} key={selectedId} className="market-detail-content">
            <div className="market-detail-cover">
              <MarketCover
                manifest={selected.manifest}
                installedBanner={
                  installedById.get(selected.manifest.id)?.manifest.banner
                }
                detail
              />
            </div>
            <div className="market-detail-identity">
              <ExtensionIcon
                kind="plugin"
                bare
                large
                icon={selectedManifest.icon}
              />
              <div>
                <h2>{selectedManifest.name}</h2>
                <p className="market-detail-meta">
                  {[selectedManifest.author, "v" + selectedManifest.version]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            {selectedManifest.description && (
              <p>{selectedManifest.description}</p>
            )}
            <MarketLocations
              manifest={selectedManifest}
              onSearch={(value, id) => {
                setLocation(id);
                onSelect();
                setCategory("");
                setQuery(value);
                setPage(0);
                requestAnimationFrame(() => {
                  search.current?.focus();
                  search.current?.select();
                });
              }}
            />
            {progress(selected.manifest.id)}
            {children}
          </div>
        </Dialog>
      )}
    </div>
  );
}
