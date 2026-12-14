import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { CardGrid } from "@yomni/ui/card";
import {
  CatalogCard,
  CollectionToolbar,
  type CatalogCardProps,
} from "@yomni/ui/collection";
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  List,
  Search,
  Sparkles,
} from "@yomni/ui/icons";
import { Button, Input } from "@yomni/ui/primitives";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { Tooltip } from "@yomni/ui/tooltip";
import { marketColumns, marketPageSize } from "./market-catalog";

function usePreferences() {
  const [list, setList] = useState(false);
  const [alphabetical, setAlphabetical] = useState(false);
  return { list, setList, alphabetical, setAlphabetical };
}
const Preferences = createContext<ReturnType<typeof usePreferences> | null>(
  null,
);

/** Layout and sorting follow the user between tabs, filters stay with their own catalog. */
export function CatalogPreferences({ children }: { children: ReactNode }) {
  return (
    <Preferences.Provider value={usePreferences()}>
      {children}
    </Preferences.Provider>
  );
}
export function useCatalogPreferences() {
  return useContext(Preferences)!;
}

export function CatalogViewSwitch() {
  const { list, setList } = useCatalogPreferences();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return (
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
  );
}

export function useCatalogFilters() {
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState<string>();
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(0);
  const returnTo = useRef<{ id: string; scrollTop: number } | null>(null);
  return {
    query,
    setQuery,
    location,
    setLocation,
    category,
    setCategory,
    page,
    setPage,
    returnTo,
  };
}
export type CatalogFilters = ReturnType<typeof useCatalogFilters>;

interface CatalogItem {
  id: string;
  name: string;
  group: string;
  searchable: string;
  locations?: readonly string[];
}

interface CatalogBrowserProps<T extends CatalogItem> {
  catalog: readonly T[];
  filters: CatalogFilters;
  toolbar: ReactNode;
  compact?: boolean;
  searchLabel: string;
  placeholder: string;
  allLabel?: string;
  groupLabel: string;
  loading?: boolean;
  empty: ReactNode;
  aboveResults?: ReactNode;
  feature?:
    | ((items: T[]) => { ordered: readonly T[]; featured: number })
    | undefined;
  selectedId?: string | undefined;
  opensInPlace?(item: T): boolean;
  onOpen(item: T): void;
  card(item: T): Omit<CatalogCardProps, "title" | "layout" | "onOpen">;
  renderDetail?(
    navigation: ReactNode,
    restoreFocus: () => void,
    searchLocation: (name: string, id: string) => void,
  ): ReactNode;
}

export function CatalogBrowser<T extends CatalogItem>({
  catalog,
  filters,
  toolbar,
  compact = false,
  searchLabel,
  placeholder,
  allLabel,
  groupLabel,
  loading,
  empty,
  aboveResults,
  feature,
  selectedId,
  opensInPlace,
  onOpen,
  card,
  renderDetail,
}: CatalogBrowserProps<T>) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const zh = lang.startsWith("zh");
  const { list, alphabetical, setAlphabetical } = useCatalogPreferences();
  const {
    query,
    setQuery,
    category,
    setCategory,
    page,
    setPage,
    location,
    setLocation,
  } = filters;
  const [columns, setColumns] = useState(4);
  const browser = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const root = browser.current!;
    const resize = () => setColumns(marketColumns(root.clientWidth));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const term = query.trim().toLowerCase();
  const { counts, matched } = useMemo(() => {
    const counts = new Map<string, number>(
      catalog.map((item) => ["-" + item.group, 0]),
    );
    const matched = catalog.filter((item) =>
      location
        ? item.locations?.includes(location)
        : item.searchable.includes(term),
    );
    for (const { group } of matched) {
      const key = "-" + group;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return { matched, counts };
  }, [catalog, term, location]);
  const active = counts.has(category) ? category : "";
  // A switch can remove the last item in a status group. Do not revive the
  // old filter the next time another member enters that state.
  useLayoutEffect(() => {
    if (compact && category && !active) {
      setCategory("");
      setPage(0);
    }
  }, [active, category, compact, setCategory, setPage]);
  const { ordered, featured } = useMemo(() => {
    const results = matched.filter(
      (item) => !active || "-" + item.group === active,
    );
    if (alphabetical) {
      const collator = new Intl.Collator(lang, {
        numeric: true,
        sensitivity: "base",
      });
      results.sort((a, b) => collator.compare(a.name, b.name));
    }
    if (feature && !term && !active && !alphabetical) return feature(results);
    return { ordered: results, featured: 0 };
  }, [matched, active, alphabetical, feature, term, lang]);
  const pageCount = Math.ceil(ordered.length / marketPageSize);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  const start = current * marketPageSize;
  const visible = ordered.slice(start, start + marketPageSize);
  const split = !list && !current ? Math.min(columns, featured) : 0;
  const index = selectedId
    ? ordered.findIndex((item) => item.id === selectedId)
    : -1;
  const move = (offset: number) => {
    const target = ordered[index + offset];
    if (target && index >= 0) {
      setPage(Math.floor((index + offset) / marketPageSize));
      onOpen(target);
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

  // Full-page details replace the catalog. Each level keeps its own return position.
  const openItem = (item: T) => {
    const pane = browser.current?.closest(".plugins-workbench");
    if (opensInPlace?.(item)) {
      // Enter from the search field should return to the matching card.
      cardButtons()[visible.indexOf(item)]?.focus({ preventScroll: true });
    } else if (!renderDetail && pane) {
      filters.returnTo.current = { id: item.id, scrollTop: pane.scrollTop };
      pane.scrollTop = 0;
    }
    onOpen(item);
  };
  useLayoutEffect(() => {
    const target = filters.returnTo.current;
    const root = browser.current;
    if (!target || !root || columns !== marketColumns(root.clientWidth)) return;
    const pane = root.closest(".plugins-workbench");
    if (pane) pane.scrollTop = target.scrollTop;
    const i = visible.findIndex(({ id }) => id === target.id);
    cardButtons()[i]?.focus({ preventScroll: true });
    filters.returnTo.current = null;
  }, [columns, filters.returnTo, visible]);

  const renderGrid = (items: typeof visible) => (
    <CardGrid
      className="market-catalog-grid"
      style={{
        gridTemplateColumns:
          "repeat(" + (list ? 1 : columns) + ", minmax(0, 1fr))",
      }}
    >
      {items.map((item) => (
        <CatalogCard
          key={item.id}
          {...card(item)}
          title={item.name}
          layout={list ? "row" : "cover"}
          onOpen={() => openItem(item)}
        />
      ))}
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

  const groups =
    compact && counts.size < 2 ? (
      <span className="bundle-member-count">
        {allLabel} <small>{matched.length}</small>
      </span>
    ) : (
      <Tabs
        variant={compact ? "quiet" : "underline"}
        size="small"
        value={active || "all"}
        onValueChange={(value) => {
          setCategory(value === "all" ? "" : value);
          setPage(0);
        }}
      >
        <TabsList aria-label={groupLabel}>
          <TabsTrigger value="all" count={matched.length}>
            {allLabel ?? (zh ? "全部" : "All")}
          </TabsTrigger>
          {[...counts].map(([key, count]) => (
            <TabsTrigger key={key} value={key} count={count}>
              {key.slice(1)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    );
  const sort = (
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
            if (event.key === "Enter") openItem(visible[0]);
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
        if (selectedId) {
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
        className="extension-collection-toolbar"
        filters={compact ? groups : toolbar}
        search={
          <Input
            ref={search}
            label={searchLabel}
            hideLabel
            leftIcon={<Search size={15} />}
            placeholder={placeholder}
            value={query}
            onChange={(value) => {
              setLocation(undefined);
              setQuery(value);
              setPage(0);
            }}
          />
        }
        actions={
          <>
            {compact && sort}
            <CatalogViewSwitch />
          </>
        }
      />
      {!compact && (
        <div className="market-toolbar">
          {groups}
          {sort}
        </div>
      )}
      {aboveResults}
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
      {!visible.length && (
        <div className="catalog-empty" role="status">
          {loading ? (
            zh ? (
              "正在获取…"
            ) : (
              "Loading…"
            )
          ) : term || active ? (
            <>
              <Search size={22} />
              {zh
                ? "没有匹配项，请调整搜索或筛选条件。"
                : "No matches. Try another search or filter."}
            </>
          ) : (
            empty
          )}
        </div>
      )}
      {selectedId &&
        renderDetail?.(
          index >= 0 && ordered.length > 1 && (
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
          ),
          () => focusCard(index),
          (value, id) => {
            setLocation(id);
            setCategory("");
            setQuery(value);
            setPage(0);
            requestAnimationFrame(() => {
              search.current?.focus();
              search.current?.select();
            });
          },
        )}
    </div>
  );
}
