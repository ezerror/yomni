import type { ReactNode } from "react";
import { Switch } from "@yomni/ui/primitives";
import { CatalogBrowser, type CatalogFilters } from "./CatalogBrowser";
import { MarketCover } from "./MarketCover";
import { useTranslation } from "react-i18next";
import {
  ExtensionCatalogItem,
  ExtensionCatalogList,
} from "@yomni/ui/extension-presentation";
import { localizeMetadata, type PluginStatus } from "@yomni/contracts";
import { ExtensionIcon } from "./ExtensionVisuals";
import { bundleMembers } from "./plugin-bundles";

interface Props {
  plugins: readonly PluginStatus[];
  browser?: { filters: CatalogFilters; toolbar: ReactNode };
  catalog?: readonly PluginStatus[];
  busy: boolean;
  pendingPluginIds?: ReadonlySet<string>;
  enabled(item: PluginStatus): boolean;
  onSelect(item: { kind: "plugin"; id: string }): void;
  onTogglePlugin(item: PluginStatus): void;
}

export function ExtensionList({
  plugins,
  browser,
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
      : manifest.kind === "skill"
        ? zh
          ? "技能"
          : "Skill"
        : zh
          ? "插件"
          : "Plugin";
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
  if (browser) {
    // Keep user-installed entries first, followed by bundles and individual built-ins.
    const rank = ({ item }: (typeof entries)[number]) =>
      item.origin !== "bundled" ? 0 : item.manifest.bundle ? 1 : 2;
    entries.sort((a, b) => rank(a) - rank(b));
    return (
      <CatalogBrowser
        filters={browser.filters}
        toolbar={browser.toolbar}
        catalog={entries}
        allLabel={zh ? "所有状态" : "All statuses"}
        groupLabel={zh ? "插件状态" : "Plugin status"}
        searchLabel={t("extensions.search")}
        placeholder={
          zh
            ? "搜索已安装的插件或包内成员"
            : "Search installed plugins or members"
        }
        empty={t("extensions.empty")}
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
        }) => ({
          className: "yomni-extension-catalog-item",
          icon: icon(item),
          cover: (
            <MarketCover
              manifest={item.manifest}
              memberIcons={members.map((member) => member.manifest.icon)}
            />
          ),
          byline: [
            origin ?? item.manifest.author,
            item.manifest.bundle ? kind : "v" + item.manifest.version,
          ]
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
        })}
      />
    );
  }
  return (
    <ExtensionCatalogList className="extension-list">
      {entries.map(
        ({
          item,
          id,
          name,
          active,
          disabled,
          group,
          origin,
          kind,
          description,
        }) => (
          <ExtensionCatalogItem
            key={id}
            iconBare={Boolean(item.manifest.icon?.startsWith("data:image/"))}
            icon={icon(item)}
            title={name}
            metadata={[origin, kind].filter(Boolean).join(" · ")}
            status={group}
            description={description ?? ""}
            enabled={active}
            onEnabledChange={() => onTogglePlugin(item)}
            onOpen={() => onSelect({ kind: "plugin", id })}
            disabled={disabled}
          />
        ),
      )}
    </ExtensionCatalogList>
  );
}
