import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginMarketEntry,
  type PluginStatus,
} from "@yomni/contracts";
import { Dialog } from "@yomni/ui/dialog";
import { Check, Package } from "@yomni/ui/icons";
import { CatalogBrowser, useCatalogFilters } from "./CatalogBrowser";
import { extensionPoints } from "./ExtensionPoints";
import { ExtensionIcon } from "./ExtensionVisuals";
import { handleAccessEscape } from "./PluginAccessCatalog";
import { MarketCover } from "./MarketCover";
import { MarketLocations } from "./MarketLocations";
import { marketCategory, marketOrder } from "./market-catalog";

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
  aboveResults?: ReactNode;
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
  aboveResults,
}: MarketCatalogProps) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const zh = lang.startsWith("zh");
  const filters = useCatalogFilters();
  const detail = useRef<HTMLDivElement>(null);
  const selectedId = selected?.manifest.id;
  const selectedManifest =
    selected && localizeMetadata(selected.manifest, lang);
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
        return {
          id: manifest.id,
          name: manifest.name,
          entry,
          manifest,
          points,
          group: label,
          locations: points.map((p) => p.id),
          searchable,
        };
      }),
    [entries, lang, zh],
  );
  const installedById = useMemo(
    () => new Map(installed.map((item) => [item.manifest.id, item])),
    [installed],
  );
  return (
    <CatalogBrowser
      catalog={catalog}
      filters={filters}
      toolbar={extensionFilter}
      aboveResults={aboveResults}
      loading={loading}
      selectedId={selectedId}
      searchLabel={
        updates
          ? zh
            ? "搜索更新"
            : "Search updates"
          : zh
            ? "搜索市场"
            : "Search market"
      }
      placeholder={
        updates
          ? zh
            ? "搜索可用更新"
            : "Search available updates"
          : zh
            ? "搜索插件、用途或作者"
            : "Search plugins, features or authors"
      }
      groupLabel={zh ? "插件分类" : "Category"}
      allLabel={
        updates ? (zh ? "可用更新" : "Available updates") : zh ? "全部" : "All"
      }
      feature={updates ? undefined : (items) => marketOrder(items, 4)}
      onOpen={({ entry }) => onSelect(entry)}
      empty={
        updates ? (
          pendingCount ? null : (
            <>
              <Check size={22} />
              {zh ? "暂无可用更新" : "No updates available"}
            </>
          )
        ) : (
          <>
            <Package size={22} />
            {zh
              ? "暂无插件，请刷新目录或添加插件来源。"
              : "No plugins found. Refresh the catalog or add a source."}
          </>
        )
      }
      card={({ entry, manifest, points, group: label }) => {
        const item = installedById.get(manifest.id);
        const location =
          points.find(
            (point) =>
              point.id !== "yomni.ui.settings" &&
              point.id !== "yomni.host.inject",
          ) ?? points[0];
        const Icon = location?.Icon ?? Package;
        const author = manifest.author || label;
        return {
          byline:
            updates && item ? (
              <span className="market-version-change">
                v{item.manifest.version} → <strong>v{manifest.version}</strong>
              </span>
            ) : item?.origin === "bundled" ? (
              author + (zh ? " · 内置" : " · Built-in")
            ) : (
              author
            ),
          description: manifest.description,
          icon: (
            <ExtensionIcon
              kind={manifest.kind === "skill" ? "skill" : "plugin"}
              bare
              icon={manifest.icon}
            />
          ),
          cover: (
            <MarketCover
              manifest={manifest}
              installedBanner={item?.manifest.banner}
            />
          ),
          metadata: (
            <span className="market-location">
              <Icon size={14} />
              <span>{location ? (zh ? location.cn : location.en) : label}</span>
              {points.length > 1 && <small>+{points.length - 1}</small>}
            </span>
          ),
          action: action(entry, true),
          children: progress(manifest.id),
        };
      }}
      renderDetail={(navigation, restoreFocus, searchLocation) =>
        selected &&
        selectedManifest && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) {
                onSelect();
                restoreFocus();
              }
            }}
            title={zh ? "插件详情" : "Plugin details"}
            icon={<Package size={16} />}
            className="market-detail"
            onEscapeKeyDown={handleAccessEscape}
            size="wide"
            footerStart={navigation}
            footer={action(selected)}
          >
            <div
              ref={detail}
              key={selectedId}
              className="market-detail-content"
            >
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
                  onSelect();
                  searchLocation(value, id);
                }}
              />
              {progress(selected.manifest.id)}
              {children}
            </div>
          </Dialog>
        )
      }
    />
  );
}
