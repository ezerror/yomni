import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useState } from "react";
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
  Blocks,
  Link as Link2,
  Plus,
  Search,
  SlidersHorizontal,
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
  const [level, setLevel] = useState<"global" | "project">(
    projectId === "independent" && !sessionId ? "global" : "project",
  );
  const [tab, setTab] = useState("added");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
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
  } = useConnectors(route ? route.projectId : projectId, sessionId, level);
  if (route) {
    const target = findConnectorSignInInstance(route.id, instances);
    const server = target?.source.kind === "custom"
      ? custom.find((row) => row.id === target.id && row.oauth)
      : undefined;
    const definition = catalog.find(
      (entry) => entry.id === target?.definitionId &&
        entry.connection.type === "mcp" && entry.connection.config.oauth,
    );
    const close = onClose ?? (() => {});
    return (
      <div className="connector-settings">
        <PluginOperationNotice cause={error} locale={i18n.language} onClose={clearError} />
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
  const entries = catalog
    .map((entry) => localizeMetadata(entry, i18n.language))
    .filter((entry) =>
      matches(
        entry.name,
        entry.description,
        entry.category,
        entry.source.kind === "plugin" ? entry.source.name : "",
      ),
    );
  const instanceLabels = connectorInstanceLabels(instances, zh);
  const rows = instances
    .map((row) => {
      const metadata = catalog.find((entry) => entry.id === row.definitionId);
      const displayName = instanceLabels.get(row.id) ?? row.name;
      if (!metadata) return { ...row, displayName };
      const localized = localizeMetadata(metadata, i18n.language);
      return {
        ...row,
        displayName:
          row.connectionType === "native" ? localized.name : displayName,
        description: localized.description,
        ...(row.connectionType === "native" ? { name: localized.name } : {}),
      };
    })
    .filter(
      (row) =>
        (tab !== "custom" || row.source.kind === "custom") &&
        matches(row.name, row.description),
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
  const categoryLabel = (category: string | undefined) =>
    ({
      development: zh ? "开发工具" : "Development",
      knowledge: zh ? "知识库" : "Knowledge",
      office: zh ? "办公协作" : "Productivity",
      productivity: zh ? "效率工具" : "Productivity",
      travel: zh ? "出行服务" : "Travel",
      self_hosted: zh ? "自部署服务" : "Self-hosted",
    })[category ?? ""] ?? (zh ? "工具与服务" : "Tools & services");
  const addCustom = () => {
    setTab("custom");
    setSelection({ type: "custom", id: "new" });
  };
  const back = () => setSelection(null);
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
      className="connector-settings"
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
          onValueChange={setTab}
          className="connector-tabs"
        >
          <TabsList aria-label={zh ? "连接器分类" : "Connector categories"}>
            <TabsTrigger value="added" count={instances.length}>
              <Link2 size={15} />
              {zh ? "已添加" : "Added"}
            </TabsTrigger>
            <TabsTrigger value="catalog" count={catalog.length}>
              <Blocks size={15} />
              {zh ? "连接器目录" : "Catalog"}
            </TabsTrigger>
            <TabsTrigger value="custom" count={customCount}>
              <SlidersHorizontal size={15} />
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
            placeholder={zh ? "搜索连接器" : "Search connectors"}
          />
        )}
        <div className="connector-scope">
          <span>{zh ? "管理范围" : "Scope"}</span>
          <Select
            label={zh ? "管理范围" : "Manage scope"}
            value={level}
            disabled={busy}
            width="compact"
            options={[
              ...(projectId === "independent" && !sessionId
                ? []
                : [
                    {
                      value: "project",
                      label:
                        projectId === "independent"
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
                setSelection(null);
              });
            }}
          />
        </div>
      </SettingsToolbar>
      {loading ? null : customId ? (
        <McpDetail
          key={customId}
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
            setTab("added");
            setSelection({ type: "instance", id });
          }}
        />
      ) : (
        <div className="connector-collection">
          {tab === "catalog"
            ? groups
                .filter((group) => group.entries.length)
                .map((group) => (
                  <section className="connector-group" key={group.title}>
                    <header className="connector-group-heading">
                      <h2>{group.title}</h2>
                      <span>{group.entries.length}</span>
                    </header>
                    <div className="connector-grid">
                      {group.entries.map((entry) => {
                        const open = () => {
                          if (busy) return;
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
                                    ? entry.source.name
                                    : categoryLabel(entry.category)
                                  : zh
                                    ? "请先启用来源插件"
                                    : "Enable source plugin"}
                              </span>
                            }
                            action={
                              <Button
                                variant="quiet"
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
                                <ArrowRight size={14} />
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
                    <div className="connector-grid">
                      {group.rows.map((row) => (
                        <CatalogCard
                          key={row.id}
                          className="connector-card connector-instance-card"
                          title={row.displayName}
                          description={
                            row.description ||
                            (zh
                              ? "通过 MCP 服务器接入的自定义服务。"
                              : "A custom service connected through an MCP server.")
                          }
                          icon={
                            <ConnectorIcon
                              definitionId={row.definitionId}
                              icon={row.icon}
                            />
                          }
                          onOpen={() => {
                            if (!busy)
                              setSelection({ type: "instance", id: row.id });
                          }}
                          badge={
                            <span className="connector-source">
                              {sourceLabel(row.source)}
                            </span>
                          }
                          metadata={<ConnectorStatus instance={row} zh={zh} />}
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
                query.trim()
                  ? zh
                    ? "没有找到连接器"
                    : "No connectors found"
                  : zh
                    ? "还没有添加连接"
                    : "No connections yet"
              }
              description={
                query.trim()
                  ? zh
                    ? "没有匹配的连接器。试试其他名称或清除搜索。"
                    : "Try another name or clear your search."
                  : zh
                    ? "从目录选择常用服务，或添加自己的 MCP 服务器。"
                    : "Choose a service from the catalog, or add your own MCP server."
              }
              actions={
                <Button
                  variant={query.trim() ? "outline" : "primary"}
                  onClick={() =>
                    query.trim() ? setQuery("") : setTab("catalog")
                  }
                >
                  {query.trim()
                    ? zh
                      ? "清除搜索"
                      : "Clear search"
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
