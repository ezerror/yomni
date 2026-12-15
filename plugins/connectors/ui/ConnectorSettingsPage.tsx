import {
  composerConnectorDirectory,
  composerShortcutKey,
  useComposerShortcuts,
} from "@yomni/ui-runtime/preference-storage";
import { usePluginUi } from "@yomni/ui-runtime";
import {
  domainProjectId,
  useApplicationServices,
} from "@yomni/plugin-sdk/application-clients";

import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata, type ConnectorInstance } from "@yomni/contracts";
import { Button, Input, Select, Switch } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { CatalogCard } from "@yomni/ui/collection";

import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import {
  requestSettingsNavigation,
  SettingsEmptyState,
  SettingsPage,
  SettingsToolbar,
} from "@yomni/ui/settings";
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Plus,
  Search,
} from "@yomni/ui/icons";
import { McpDetail } from "./McpDetail";
import { PluginOperationNotice } from "./PluginOperationNotice";
import { ConnectorDetail } from "./ConnectorDetail";
import { ConnectorIcon } from "./ConnectorIcon";
import { ConnectorStatus } from "./ConnectorStatus";
import { useConnectors } from "./useConnectors";
import { connectorInstanceLabels } from "./instance-names";
import {
  connectorInstanceRoute,
  findConnectorSignInInstance,
} from "./connector-instance-route";
import "./extensions.css";
import "./connectors.css";

type Selection = {
  type: "instance" | "definition" | "custom";
  id: string;
} | null;

export function ConnectorSettingsPage({
  projectId,
  sessionId,
  initialPage,
  onClose,
}: {
  projectId: string;
  sessionId?: string | undefined;
  initialPage?: string | undefined;
  onClose?: (() => void) | undefined;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const currentProject = domainProjectId(projectId) ?? null;
  const [level, setLevel] = useState<"global" | "project">(
    !currentProject && !sessionId ? "global" : "project",
  );
  const [tab, setTab] = useState("added");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const opener = useRef<string | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const selectTab = (next: string) => {
    setQuery("");
    setFilter("all");
    setTab(next);
  };
  const [selection, setSelection] = useState<Selection>(() => {
    if (initialPage?.startsWith("configure:"))
      return { type: "instance", id: initialPage.slice("configure:".length) };
    if (initialPage?.startsWith("add:"))
      return { type: "definition", id: initialPage.slice("add:".length) };
    return null;
  });
  const route = connectorInstanceRoute(initialPage, projectId);
  const {
    scope,
    catalog,
    instances,
    custom,
    loading,
    busy,
    error,
    clearError,
    perform,
  } = useConnectors(currentProject, sessionId, level);
  const workspace = usePluginUi();
  const shortcuts = composerConnectorDirectory(catalog, instances, zh);
  const { preferences, save } = useComposerShortcuts(
    composerShortcutKey(
      workspace.accountKey,
      projectId || workspace.projectId || "independent",
    ),
    shortcuts,
  );
  const [pinError, setPinError] = useState(false);
  useLayoutEffect(() => {
    if (loading || selection || !opener.current || !list.current) return;
    const card = list.current.querySelector<HTMLElement>(
      "#" + CSS.escape(opener.current),
    );
    card?.querySelector<HTMLButtonElement>(".yomni-catalog-card-open")?.focus();
    opener.current = undefined;
  }, [loading, selection]);
  if (route) {
    const target = findConnectorSignInInstance(route.id, instances);
    const server =
      target?.source.kind === "custom"
        ? custom.find((row) => row.id === target.id && row.oauth)
        : undefined;
    const definition = catalog.find(
      (entry) =>
        entry.id === target?.definitionId &&
        entry.connection.type === "mcp" &&
        entry.connection.config.oauth,
    );
    const close = onClose ?? (() => {});
    return (
      <div className="connector-settings">
        <PluginOperationNotice
          cause={error}
          locale={i18n.language}
          onClose={clearError}
        />
        {loading ? (
          <p role="status">{zh ? "正在加载连接器…" : "Loading connection…"}</p>
        ) : server ? (
          <McpDetail
            key={server.id}
            connectorMode
            readOnlyConfiguration
            item={server}
            scope={scope}
            busy={busy}
            perform={perform}
            onBack={close}
          />
        ) : target && definition ? (
          <ConnectorDetail
            key={target.id}
            definition={definition}
            instance={target}
            displayName={connectorInstanceLabels(instances, zh).get(target.id)}
            scope={scope}
            busy={busy}
            perform={perform}
            onBack={close}
            onCreated={close}
          />
        ) : (
          <DialogNotice tone="error">
            {zh
              ? "当前工作区无法使用此连接。请在连接器中启用该连接后重试。"
              : "This connection is unavailable in the current workspace. Enable it in Connectors, then try again."}
          </DialogNotice>
        )}
      </div>
    );
  }
  const instance =
    selection?.type === "instance"
      ? instances.find((row) => row.id === selection.id)
      : undefined;
  const definition = catalog.find(
    (entry) =>
      entry.id ===
      (selection?.type === "definition"
        ? selection.id
        : instance?.definitionId),
  );
  const customId =
    selection?.type === "custom"
      ? selection.id
      : instance?.source.kind === "custom"
        ? instance.id
        : undefined;
  const matches = (...values: (string | undefined)[]) =>
    values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const categoryLabels: Record<string, string> = {
    development: zh ? "开发工具" : "Development",
    knowledge: zh ? "知识库" : "Knowledge",
    office: zh ? "办公协作" : "Office",
    productivity: zh ? "效率工具" : "Productivity",
    travel: zh ? "出行服务" : "Travel",
    self_hosted: zh ? "自部署服务" : "Self-hosted",
    other: zh ? "工具与服务" : "Tools & services",
  };
  const category = (value?: string) =>
    value && Object.hasOwn(categoryLabels, value) ? value : "other";
  const categoryLabel = (value?: string) => categoryLabels[category(value)]!;
  const byDefinition = new Map(catalog.map((entry) => [entry.id, entry]));
  const categories = [
    ...new Set(catalog.map((item) => category(item.category))),
  ];
  const connectionFilter = (row: ConnectorInstance) => {
    if (row.state === "error" || row.state === "unavailable")
      return "attention";
    return row.enabled ? "enabled" : "disabled";
  };
  const filtered = Boolean(query.trim()) || filter !== "all";
  const entries = catalog
    .map((entry) => localizeMetadata(entry, i18n.language))
    .filter(
      (entry) =>
        (filter === "all" || category(entry.category) === filter) &&
        matches(
          entry.name,
          categoryLabel(entry.category),
          entry.description,
          entry.category,
          entry.source.kind === "plugin" ? entry.source.name : "",
        ),
    );
  const instanceLabels = connectorInstanceLabels(instances, zh);
  const rows = instances
    .map((row) => {
      const metadata = row.definitionId
        ? byDefinition.get(row.definitionId)
        : undefined;
      const displayName = instanceLabels.get(row.id) ?? row.name;
      if (!metadata) return { ...row, displayName, definitionName: undefined };
      const localized = localizeMetadata(metadata, i18n.language);
      return {
        ...row,
        displayName:
          row.connectionType === "native" ? localized.name : displayName,
        description: localized.description,
        definitionName: metadata.name,
        ...(row.connectionType === "native" ? { name: localized.name } : {}),
      };
    })
    .filter(
      (row) =>
        (tab !== "custom" || row.source.kind === "custom") &&
        (filter === "all" || connectionFilter(row) === filter) &&
        matches(
          row.name,
          row.displayName,
          row.description,
          row.source.kind === "plugin" ? row.source.name : undefined,
        ),
    );
  const customCount = instances.filter(
    (row) => row.source.kind === "custom",
  ).length;
  const sourceLabel = (source: ConnectorInstance["source"]) =>
    source.kind === "builtin"
      ? zh
        ? "内置"
        : "Built-in"
      : source.kind === "custom"
        ? zh
          ? "自定义 MCP"
          : "Custom MCP"
        : source.name;
  const addCustom = () => {
    selectTab("custom");
    setSelection({ type: "custom", id: "new" });
  };
  const back = () => {
    setPinError(false);
    setSelection(null);
  };
  const shortcut = shortcuts.find((item) =>
    instance
      ? item.instance?.id === instance.id
      : selection?.type === "definition"
        ? item.id === definition?.id
        : !!customId && item.instance?.id === customId,
  );
  const pinned = !!shortcut && preferences.pins.includes(shortcut.id);
  const atLimit =
    !pinned &&
    shortcuts.filter((i) => preferences.pins.includes(i.id)).length >= 5;
  const groups =
    tab === "catalog"
      ? [
          {
            title: zh ? "内置连接器" : "Built-in connectors",
            entries: entries.filter((entry) => entry.source.kind === "builtin"),
          },
          {
            title: zh ? "插件提供" : "From your plugins",
            entries: entries.filter((entry) => entry.source.kind === "plugin"),
          },
        ]
      : [];
  const instanceGroups =
    tab === "custom"
      ? [{ title: zh ? "自定义连接" : "Custom connections", rows }]
      : [
          {
            title: zh ? "服务连接" : "Service connections",
            rows: rows.filter((row) => row.connectionType !== "native"),
          },
          {
            title: zh ? "插件连接器" : "Plugin connectors",
            rows: rows.filter((row) => row.connectionType === "native"),
          },
        ];

  return (
    <SettingsPage
      className="connector-settings yomni-workbench-collection"
      variant="collection"
      width="wide"
      title={zh ? "连接器" : "Connectors"}
      actions={
        !selection ? (
          <Button variant="outline" disabled={busy} onClick={addCustom}>
            <Plus size={15} />
            {zh ? "添加自定义连接器" : "Add custom connector"}
          </Button>
        ) : undefined
      }
    >
      <PluginOperationNotice
        cause={error}
        locale={i18n.language}
        onClose={clearError}
      />
      {!selection && (
        <Tabs
          variant="underline"
          size="small"
          value={tab}
          onValueChange={selectTab}
          className="connector-tabs"
        >
          <TabsList aria-label={zh ? "连接器分类" : "Connector categories"}>
            <TabsTrigger value="added" count={instances.length}>
              {zh ? "已添加" : "Added"}
            </TabsTrigger>
            <TabsTrigger value="catalog" count={catalog.length}>
              {zh ? "连接器目录" : "Catalog"}
            </TabsTrigger>
            <TabsTrigger value="custom" count={customCount}>
              {zh ? "自定义连接器" : "Custom"}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      <SettingsToolbar
        className={`connector-toolbar${selection ? " connector-toolbar-detail" : ""}`}
      >
        {selection ? (
          <Button
            variant="quiet"
            onClick={() => requestSettingsNavigation(back)}
            className="connector-back"
          >
            <ArrowLeft size={15} />
            {zh ? "返回连接器" : "Back to connectors"}
          </Button>
        ) : (
          <Input
            label={zh ? "搜索连接器" : "Search connectors"}
            hideLabel
            leftIcon={<Search size={15} />}
            value={query}
            onChange={setQuery}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
              if (event.key === "Enter" && query.trim()) {
                event.preventDefault();
                list.current
                  ?.querySelector<HTMLButtonElement>(".yomni-catalog-card-open")
                  ?.click();
              }
            }}
            placeholder={zh ? "搜索连接器" : "Search connectors"}
          />
        )}
        {!selection &&
          (tab === "catalog" ||
            (tab === "custom" ? customCount : instances.length) > 0 ||
            filter !== "all") && (
            <Select
              label={
                tab === "catalog"
                  ? zh
                    ? "服务类别"
                    : "Service category"
                  : zh
                    ? "连接状态"
                    : "Connection status"
              }
              width="compact"
              value={filter}
              onValueChange={setFilter}
              options={
                tab === "catalog"
                  ? [
                      {
                        value: "all",
                        label: zh ? "全部类别" : "All categories",
                      },
                      ...categories.map((value) => ({
                        value,
                        label: categoryLabel(value),
                      })),
                    ]
                  : [
                      { value: "all", label: zh ? "全部状态" : "All statuses" },
                      { value: "enabled", label: zh ? "已启用" : "Enabled" },
                      { value: "disabled", label: zh ? "未启用" : "Disabled" },
                      {
                        value: "attention",
                        label: zh ? "需处理" : "Needs attention",
                      },
                    ]
              }
            />
          )}
        {selection && shortcut && (
          <div className="connector-scope">
            <Switch
              showLabel
              label={zh ? "固定到输入框" : "Pin to composer"}
              checked={pinned}
              disabled={atLimit || busy}
              onCheckedChange={(on) =>
                setPinError(
                  !save({
                    ...preferences,
                    pins: on
                      ? [...preferences.pins, shortcut.id]
                      : preferences.pins.filter((id) => id !== shortcut.id),
                  }),
                )
              }
            />
          </div>
        )}
        <div className="connector-scope">
          <span>{zh ? "管理范围" : "Scope"}</span>
          <Select
            label={zh ? "管理范围" : "Manage scope"}
            value={level}
            disabled={busy}
            width="compact"
            options={[
              ...(!currentProject && !sessionId
                ? []
                : [
                    {
                      value: "project",
                      label: !currentProject
                        ? zh
                          ? "当前对话"
                          : "Current conversation"
                        : zh
                          ? "当前项目"
                          : "Current project",
                    },
                  ]),
              { value: "global", label: zh ? "所有工作区" : "All workspaces" },
            ]}
            onValueChange={(value) => {
              requestSettingsNavigation(() => {
                setLevel(value as typeof level);
                setFilter("all");
                opener.current = undefined;
                if (!customId || !instance) setSelection(null);
              });
            }}
          />
        </div>
      </SettingsToolbar>
      {selection && shortcut && atLimit && (
        <DialogNotice>
          {zh
            ? "已固定 5 项，请先取消固定一项。"
            : "Unpin one of the five shortcuts first."}
        </DialogNotice>
      )}
      {pinError && (
        <DialogNotice tone="error">
          {zh
            ? "未能保存快捷方式，请重试。"
            : "Could not save the shortcut. Try again."}
        </DialogNotice>
      )}
      {loading ? null : customId ? (
        <McpDetail
          key={level + ":" + customId}
          onEditGlobal={() =>
            requestSettingsNavigation(() => setLevel("global"))
          }
          connectorMode
          item={custom.find((row) => row.id === customId)}
          scope={scope}
          busy={busy}
          perform={perform}
          onBack={back}
        />
      ) : selection && (definition || instance) ? (
        <ConnectorDetail
          key={selection.id}
          definition={definition}
          instance={instance}
          displayName={instance ? instanceLabels.get(instance.id) : undefined}
          scope={scope}
          busy={busy}
          perform={perform}
          onBack={back}
          onCreated={(id) => {
            selectTab("added");
            setSelection({ type: "instance", id });
          }}
        />
      ) : (
        <div
          className="connector-collection yomni-workbench-reveal"
          ref={list}
          key={tab}
        >
          {tab === "catalog"
            ? groups
                .filter((group) => group.entries.length)
                .map((group) => (
                  <section className="connector-group" key={group.title}>
                    <header className="connector-group-heading">
                      <h2>{group.title}</h2>
                      <span>{group.entries.length}</span>
                    </header>
                    <div className="atlas-grid">
                      {group.entries.map((entry) => {
                        const open = () => {
                          if (busy) return;
                          opener.current = "service-" + entry.id;
                          setSelection({
                            type:
                              entry.connection.type === "native"
                                ? "instance"
                                : "definition",
                            id:
                              entry.connection.type === "native"
                                ? `native:${entry.id}`
                                : entry.id,
                          });
                        };
                        return (
                          <CatalogCard
                            key={entry.id}
                            id={"service-" + entry.id}
                            layout="tile"
                            className="connector-card"
                            title={entry.name}
                            description={entry.description}
                            icon={
                              <ConnectorIcon
                                definitionId={entry.id}
                                icon={entry.icon}
                              />
                            }
                            onOpen={open}
                            metadata={
                              <span>
                                {entry.available
                                  ? entry.source.kind === "plugin"
                                    ? entry.connection.type === "native"
                                      ? zh
                                        ? "插件提供"
                                        : "Plugin"
                                      : entry.source.name
                                    : categoryLabel(entry.category)
                                  : zh
                                    ? "请先启用来源插件"
                                    : "Enable source plugin"}
                              </span>
                            }
                            action={
                              <Button
                                variant="secondary"
                                size="small"
                                disabled={busy}
                                onClick={open}
                              >
                                {entry.connection.type === "native"
                                  ? zh
                                    ? "管理"
                                    : "Manage"
                                  : zh
                                    ? "添加"
                                    : "Add"}
                                <ChevronRight size={14} />
                              </Button>
                            }
                          />
                        );
                      })}
                    </div>
                  </section>
                ))
            : instanceGroups
                .filter((group) => group.rows.length)
                .map((group) => (
                  <section className="connector-group" key={group.title}>
                    <header className="connector-group-heading">
                      <h2>{group.title}</h2>
                      <span>{group.rows.length}</span>
                    </header>
                    <div className="atlas-grid">
                      {group.rows.map((row) => (
                        <CatalogCard
                          key={row.id}
                          layout="tile"
                          id={"connection-" + row.id}
                          className="connector-card connector-instance-card"
                          title={row.displayName}
                          description={row.description}
                          byline={
                            row.source.kind === "custom" ||
                            (row.source.kind === "plugin" &&
                              row.source.name !== row.displayName &&
                              row.source.name !== row.definitionName)
                              ? sourceLabel(row.source)
                              : undefined
                          }
                          icon={
                            <ConnectorIcon
                              definitionId={row.definitionId}
                              icon={row.icon}
                            />
                          }
                          onOpen={() => {
                            if (busy) return;
                            opener.current = "connection-" + row.id;
                            setSelection({ type: "instance", id: row.id });
                          }}
                          metadata={
                            <>
                              {row.tools.length > 0 && (
                                <span className="connector-tool-count">
                                  {zh
                                    ? row.tools.length + " 个工具"
                                    : row.tools.length +
                                      (row.tools.length === 1
                                        ? " tool"
                                        : " tools")}
                                </span>
                              )}
                              <ConnectorStatus instance={row} zh={zh} />
                            </>
                          }
                          action={
                            <Switch
                              label={row.displayName}
                              checked={row.enabled}
                              disabled={busy || row.state === "unavailable"}
                              onCheckedChange={(enabled) =>
                                void perform(() =>
                                  services.connectors.setEnabled(
                                    row.id,
                                    enabled,
                                    scope,
                                  ),
                                )
                              }
                            />
                          }
                        />
                      ))}
                    </div>
                  </section>
                ))}
          {!(tab === "catalog" ? entries.length : rows.length) && (
            <SettingsEmptyState
              title={
                filtered
                  ? zh
                    ? "没有找到连接器"
                    : "No connectors found"
                  : zh
                    ? "还没有添加连接"
                    : "No connections yet"
              }
              actions={
                <Button
                  variant={filtered ? "outline" : "primary"}
                  onClick={() =>
                    filtered
                      ? selectTab(tab)
                      : tab === "custom"
                        ? addCustom()
                        : selectTab("catalog")
                  }
                >
                  {filtered
                    ? zh
                      ? "清除筛选"
                      : "Clear filters"
                    : tab === "custom"
                      ? zh
                        ? "添加自定义连接器"
                        : "Add custom connector"
                      : zh
                        ? "浏览连接器目录"
                        : "Browse catalog"}
                  <ArrowRight size={14} />
                </Button>
              }
            />
          )}
        </div>
      )}
    </SettingsPage>
  );
}
