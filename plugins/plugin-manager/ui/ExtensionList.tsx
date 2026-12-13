import type { ReactNode } from "react";
import { Switch } from "@yomni/ui/primitives";
import { CatalogBrowser, type CatalogFilters } from "./CatalogBrowser";
import { MarketCover } from "./MarketCover";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginManifest,
  type PluginStatus,
} from "@yomni/contracts";
import { ExtensionIcon } from "./ExtensionVisuals";
import { bundleMembers } from "./plugin-bundles";

interface Props {
  plugins: readonly PluginStatus[];
  filters: CatalogFilters;
  toolbar?: ReactNode;
  bundle?: PluginManifest["bundle"];
  catalog?: readonly PluginStatus[];
  busy: boolean;
  pendingPluginIds?: ReadonlySet<string>;
  enabled(item: PluginStatus): boolean;
  onSelect(item: { kind: "plugin"; id: string }): void;
  onTogglePlugin(item: PluginStatus): void;
}

export function ExtensionList({
  plugins,
  filters,
  toolbar,
  bundle,
  catalog = plugins,
  busy,
  pendingPluginIds,
  enabled,
  onSelect,
  onTogglePlugin,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const entries = plugins.map((item) => {
    const { manifest } = item;
    const access = manifest.declarations?.provides?.access?.find(
      (entry) => entry.description,
    );
    const description =
      manifest.description ||
      (access && localizeMetadata(access, i18n.language).description);
    const members = bundleMembers(item, catalog);
    const active = enabled(item);
    const state = item.error
      ? "error"
      : item.pendingGrant
        ? "approval"
        : !active && members.some((member) => member.enabled && member.granted)
          ? "partial"
          : active
            ? "enabled"
            : "disabled";
    const group = {
      error: zh ? "异常" : "Error",
      approval: zh ? "待授权" : "Needs approval",
      partial: t("extensions.partiallyEnabled"),
      enabled: zh ? "已启用" : "Enabled",
      disabled: zh ? "已停用" : "Disabled",
    }[state];
    const kind = manifest.bundle
      ? t("extensions.bundleMembers", { count: members.length })
      : "v" + manifest.version;
    const origin =
      item.origin === "bundled" ? (zh ? "内置" : "Built-in") : undefined;
    // Keep stable IDs and member names searchable without listing members twice.
    const searchable = [item, ...members]
      .flatMap(({ manifest }) => [
        manifest.id,
        manifest.name,
        manifest.description,
        manifest.author,
      ])
      .concat([description])
      .join(" ")
      .toLowerCase();
    return {
      item,
      id: manifest.id,
      name: manifest.name,
      group,
      state,
      members,
      description,
      active,
      origin,
      kind,
      searchable,
      disabled: busy || pendingPluginIds?.has(manifest.id) === true,
    };
  });
  const icon = ({ manifest }: PluginStatus) => (
    <ExtensionIcon
      bare
      icon={manifest.icon}
      kind={manifest.kind ?? "plugin"}
      {...(manifest.category ? { category: manifest.category } : {})}
    />
  );
  const inBundle = Boolean(bundle);
  if (bundle) {
    // The default order follows the author's grouping, independent of installation order.
    const order = new Map(bundle.members.map(({ id }, index) => [id, index]));
    entries.sort(
      (a, b) =>
        (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size),
    );
  } else {
    // Keep user-installed entries first, followed by bundles and individual built-ins.
    const rank = ({ item }: (typeof entries)[number]) =>
      item.origin !== "bundled" ? 0 : item.manifest.bundle ? 1 : 2;
    entries.sort((a, b) => rank(a) - rank(b));
  }
  const memberSearch = zh ? "搜索包内插件" : "Search this bundle";
  return (
    <CatalogBrowser
      filters={filters}
      toolbar={toolbar}
      compact={inBundle}
      catalog={entries}
      allLabel={
        inBundle
          ? zh
            ? "包内插件"
            : "Plugins"
          : zh
            ? "所有状态"
            : "All statuses"
      }
      groupLabel={zh ? "插件状态" : "Plugin status"}
      searchLabel={inBundle ? memberSearch : t("extensions.search")}
      placeholder={
        inBundle
          ? memberSearch
          : zh
            ? "搜索已安装的插件或包内成员"
            : "Search installed plugins or members"
      }
      empty={t("extensions.empty")}
      opensInPlace={({ item }) => !item.manifest.bundle}
      onOpen={({ id }) => onSelect({ kind: "plugin", id })}
      card={({
        item,
        active,
        state,
        members,
        origin,
        kind,
        disabled,
        group,
        description,
      }) => {
        const cover = (
          <MarketCover
            member={inBundle}
            manifest={item.manifest}
            memberIcons={members.map((member) => member.manifest.icon)}
          />
        );
        return {
          className: "yomni-extension-catalog-item",
          icon: inBundle ? cover : icon(item),
          cover,
          byline: [origin ?? item.manifest.author, kind]
            .filter(Boolean)
            .join(" · "),
          description,
          metadata: (
            <span className="catalog-state" data-state={state}>
              {group}
            </span>
          ),
          action: (
            <Switch
              label={item.manifest.name}
              checked={active}
              disabled={disabled}
              onCheckedChange={() => onTogglePlugin(item)}
            />
          ),
        };
      }}
    />
  );
}
