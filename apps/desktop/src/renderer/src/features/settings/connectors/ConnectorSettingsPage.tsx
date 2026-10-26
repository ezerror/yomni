import { useState } from "react";
import { useTranslation } from "react-i18next";
import { localizeMetadata } from "@anypal/contracts";
import {
  Button,
  CollectionToolbar,
  DialogNotice,
  Input,
  ManageItem,
  ManageList,
  Select,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@anypal/ui";
import { SettingsPage } from "@anypal/ui/settings";
import { Search } from "@anypal/ui/icons";
import { ExtensionIcon } from "../plugins/ExtensionVisuals";
import { McpDetail } from "../plugins/McpDetail";
import { PluginOperationNotice } from "../plugins/PluginOperationNotice";
import { ConnectorDetail } from "./ConnectorDetail";
import { useConnectors } from "./useConnectors";
import "../plugins/plugins.css";
import "./connectors.css";

type Selection = {
  type: "instance" | "definition" | "custom";
  id: string;
} | null;
export function ConnectorSettingsPage({
  projectId,
  sessionId,
}: {
  projectId: string;
  sessionId?: string | undefined;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [level, setLevel] = useState<"global" | "project">(
    projectId === "independent" && !sessionId ? "global" : "project",
  );
  const [tab, setTab] = useState("added");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<Selection>(null);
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
  } = useConnectors(projectId, sessionId, level);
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
  const rows = instances.filter(
    (row) =>
      (tab !== "custom" || row.source.kind === "custom") &&
      matches(row.name, row.description),
  );
  const stateLabel = (state: string) =>
    ({
      connected: zh ? "已连接" : "Connected",
      disconnected: zh ? "未连接" : "Disconnected",
      connecting: zh ? "连接中" : "Connecting",
      error: zh ? "连接异常" : "Connection error",
      unavailable: zh ? "来源不可用" : "Unavailable",
    })[state];
  const sourceLabel = (source: (typeof instances)[number]["source"]) =>
    source.kind === "builtin"
      ? zh
        ? "内置"
        : "Built-in"
      : source.kind === "custom"
        ? zh
          ? "自定义"
          : "Custom"
        : source.name;
  const customId =
    selection?.type === "custom"
      ? selection.id
      : instance?.source.kind === "custom"
        ? instance.id
        : undefined;
  return (
    <SettingsPage
      className="extension-manager connector-settings"
      title={zh ? "连接器" : "Connectors"}
      description={
        zh
          ? "连接外部服务和本地能力，在对话中使用。"
          : "Connect services and local capabilities for your conversations."
      }
      actions={
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => {
            setTab("custom");
            setSelection({ type: "custom", id: "new" });
          }}
        >
          {zh ? "添加自定义连接器" : "Add custom connector"}
        </Button>
      }
    >
      <PluginOperationNotice
        cause={error}
        locale={i18n.language}
        onClose={clearError}
      />
      <div className="extension-scope">
        <span>{zh ? "管理范围" : "Manage scope"}</span>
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
            setLevel(value as typeof level);
            setSelection(null);
          }}
        />
      </div>
      {loading ? (
        <DialogNotice>
          {zh ? "正在加载连接器…" : "Loading connectors…"}
        </DialogNotice>
      ) : customId ? (
        <McpDetail
          key={customId}
          connectorMode
          item={custom.find((row) => row.id === customId)}
          scope={scope}
          busy={busy}
          perform={perform}
          onBack={() => setSelection(null)}
        />
      ) : selection && (definition || instance) ? (
        <ConnectorDetail
          key={selection.id}
          definition={definition}
          instance={instance}
          scope={scope}
          busy={busy}
          perform={perform}
          onBack={() => setSelection(null)}
          onCreated={(id) => {
            setTab("added");
            setSelection({ type: "instance", id });
          }}
        />
      ) : (
        <>
          <CollectionToolbar
            layout="inline"
            filters={
              <Tabs variant="quiet" value={tab} onValueChange={setTab}>
                <TabsList
                  aria-label={zh ? "连接器分类" : "Connector categories"}
                >
                  <TabsTrigger value="added">
                    {zh ? "已添加" : "Added"} ({instances.length})
                  </TabsTrigger>
                  <TabsTrigger value="catalog">
                    {zh ? "连接器目录" : "Catalog"} ({catalog.length})
                  </TabsTrigger>
                  <TabsTrigger value="custom">
                    {zh ? "自定义连接器" : "Custom"} (
                    {
                      instances.filter((row) => row.source.kind === "custom")
                        .length
                    }
                    )
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            }
            search={
              <Input
                label={zh ? "搜索连接器" : "Search connectors"}
                hideLabel
                leftIcon={<Search size={15} />}
                value={query}
                onChange={setQuery}
                placeholder={zh ? "搜索连接器" : "Search connectors"}
              />
            }
          />
          <ManageList>
            {tab === "catalog"
              ? entries.map((entry) => (
                  <ManageItem
                    key={entry.id}
                    variant="row"
                    density="compact"
                    icon={<ExtensionIcon bare kind="mcp" icon={entry.icon} />}
                    title={entry.name}
                    description={entry.description}
                    metadata={sourceLabel(entry.source)}
                    status={
                      !entry.available
                        ? zh
                          ? "请先启用来源插件"
                          : "Enable source plugin"
                        : undefined
                    }
                    actions={
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          if (entry.connection.type === "native")
                            setSelection({
                              type: "instance",
                              id: `native:${entry.id}`,
                            });
                          else
                            setSelection({ type: "definition", id: entry.id });
                        }}
                      >
                        {entry.connection.type === "native"
                          ? zh
                            ? "管理"
                            : "Manage"
                          : zh
                            ? "添加"
                            : "Add"}
                      </Button>
                    }
                  />
                ))
              : rows.map((row) => (
                  <ManageItem
                    key={row.id}
                    variant="row"
                    density="compact"
                    icon={<ExtensionIcon bare kind="mcp" icon={row.icon} />}
                    title={row.name}
                    description={row.description}
                    metadata={sourceLabel(row.source)}
                    status={stateLabel(row.state)}
                    disabled={busy}
                    actions={
                      <Switch
                        label={row.name}
                        checked={row.enabled}
                        disabled={busy || row.state === "unavailable"}
                        onCheckedChange={(enabled) =>
                          void perform(() =>
                            window.pal.connectors.setEnabled(
                              row.id,
                              enabled,
                              scope,
                            ),
                          )
                        }
                      />
                    }
                    onOpen={() =>
                      setSelection({ type: "instance", id: row.id })
                    }
                  />
                ))}
          </ManageList>
          {!(tab === "catalog" ? entries.length : rows.length) && (
            <DialogNotice>
              {query.trim()
                ? zh
                  ? "没有匹配的连接器。"
                  : "No matching connectors."
                : zh
                  ? "尚未添加连接器，可从目录选择或添加自定义连接器。"
                  : "Choose a connector from the catalog or add a custom connector."}
            </DialogNotice>
          )}
        </>
      )}
    </SettingsPage>
  );
}
