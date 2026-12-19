import { Tabs, TabsList, TabsTrigger } from "@yomni/ui";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccountModelEditor } from "./AccountModelEditor";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  AgentConnection,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
  ModelProfile,
  VendorAccountProvider,
} from "@yomni/contracts";
import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import { IconButton, Input, isImeComposing } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import {
  SettingsPage,
  SettingsSurface,
  SettingsLeaveGuard,
} from "@yomni/ui/settings";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { Menu } from "@yomni/ui/menu";
import {
  ModelManagementRow,
  ModelGlyph,
  ModelCatalogHeader,
  ModelCatalogLimits,
} from "@yomni/ui/model-controls";
import { AccountUsage } from "@yomni/ui/account-usage";
import type { CliResetOutcome } from "@yomni/contracts/model-cli";
import type { ModelAccountStatus } from "@yomni/contracts";
import {
  Plus,
  RefreshCw,
  Search,
  Pencil,
  Trash2,
  Cpu,
  Power,
  Settings2,
  ArrowUpRight,
} from "@yomni/ui/icons";
import {
  type ModelSettingsNavigation,
  modelTarget,
  engineTarget,
} from "./settings-navigation";
import { ModelCatalogToolbar } from "./ModelCatalogToolbar";
import { useModelCatalogCopy } from "./model-catalog-copy";
import { LocalEmbeddingModels } from "./LocalEmbeddingModels";
import { useLocalEmbeddingControls } from "./use-local-embedding-controls";
import { ConnectionDetails } from "./ConnectionDetails";
import { ProviderDirectory, type ProviderChoice } from "./ProviderDirectory";
import { ServiceProfileDialog } from "./ServiceProfileDialog";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { VendorLoginDialog } from "./VendorLoginDialog";
import { CliVersionMaintenance } from "./CliVersionMaintenance";
import { useConnectionMaintenanceCopy } from "./connection-maintenance-copy";
import {
  sourceOrder,
  type ConnectionRow,
  type EditableConnectionRow,
} from "./connection-rows";
import { useConnectionProbes } from "./use-connection-probes";
import { Tooltip } from "@yomni/ui/tooltip";
import { recentlyInspected, rememberCliStatus } from "./recent-cli-status";
import { ModelOverview } from "./ModelOverview";
import "./models.css";
import "@yomni/ui/model-controls.css";
import "./model-connections.css";

interface Props extends ModelSettingsNavigation {
  profiles: readonly ModelProfile[];
  profilesReady: boolean;
  onChanged(): Promise<void>;
}

// Keep custom account names intact, even when they contain parentheses.
function connectionLabel(row: ConnectionRow) {
  if (row.kind === "local") return "ONNX";
  if (row.kind !== "account" || row.name !== row.account.vendorName)
    return row.name;
  return row.name.replace(/\s*[(（][^()（）]*[)）]\s*$/, "") || row.name;
}

function matchesProvider(row: ConnectionRow, query: string) {
  return `${row.name} ${row.brand}`
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase());
}

export function ModelSettingsPage(props: Props) {
  return <ModelConnections key={props.initialPage} {...props} />;
}

function ModelConnections({
  initialPage,
  currentModel,
  onCurrentModelChange,
  profiles,
  profilesReady,
  onChanged,
  onNavigateSettings,
}: Props) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const copy = useModelCatalogCopy();
  const zh = i18n.language.startsWith("zh");
  const target = modelTarget(initialPage);
  const [filter, setFilter] = useState<"all" | "chat" | "embedding">(
    initialPage === "embedding" || target.filter === "embedding"
      ? "embedding"
      : target.filter === "chat"
        ? "chat"
        : "all",
  );
  const [query, setQuery] = useState(target.query ?? "");
  const [selection, setSelection] = useState(
    target.connectionId ? `cli:${target.connectionId}` : "",
  );
  const [usageHost, setUsageHost] = useState<HTMLDivElement | null>(null);
  const [connections, setConnections] = useState<readonly AgentConnection[]>(
    [],
  );
  const [vendors, setVendors] = useState<readonly VendorAccountProvider[]>([]);
  const [adapters, setAdapters] = useState<
    readonly ConnectionAdapterDescriptor[]
  >([]);
  const [adding, setAdding] = useState(false);
  const [choice, setChoice] = useState<ProviderChoice>();
  const [editingApi, setEditingApi] = useState<ModelProfile>();
  const [renaming, setRenaming] = useState<EditableConnectionRow>();
  const connectionActionsRef = useRef<HTMLButtonElement>(null);
  const [newName, setNewName] = useState("");
  const [editingCli, setEditingCli] = useState<AgentConnection>();
  const [removing, setRemoving] = useState<EditableConnectionRow>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [editorRevision, setEditorRevision] = useState(0);
  const [editorBusy, setEditorBusy] = useState(false);
  const [pending, setPending] = useState<() => void>();
  const [error, setError] = useState("");
  const [sources, setSources] = useState<"initial" | "ready" | "refreshing">("initial");
  const initial = !profilesReady || sources === "initial";
  const loading = initial || sources === "refreshing";
  const [reload, setReload] = useState(0);
  const local = useLocalEmbeddingControls(
    selection === "local:embeddings" || filter === "embedding",
  );
  useEffect(() => {
    let active = true;
    setSources((value) => value === "initial" ? value : "refreshing");
    setError("");
    void services.connections
      .discover({ version: false })
      .catch((cause: unknown) =>
        console.warn("Local CLI detection failed", cause),
      );
    void Promise.allSettled([
      services.connections.list(),
      services.accounts.list(),
      services.connections.adapters(),
    ]).then((results) => {
      if (!active) return;
      const [cli, accounts, cliAdapters] = results;
      if (cli.status === "fulfilled") setConnections(cli.value);
      if (accounts.status === "fulfilled") setVendors(accounts.value);
      if (cliAdapters.status === "fulfilled") setAdapters(cliAdapters.value);
      if (results.some((result) => result.status === "rejected"))
        setError(
          zh
            ? "部分连接未能加载，请重试。"
            : "Some connections could not be loaded. Retry.",
        );
      setSources("ready");
    });
    return () => {
      active = false;
    };
  }, [reload, services, zh]);
  async function refresh() {
    await onChanged();
    setReload((value) => value + 1);
  }
  function updateAccountStatus(id: string, status: ModelAccountStatus) {
    setVendors((items) =>
      items.map((vendor) =>
        vendor.accounts.some((account) => account.id === id)
          ? {
              ...vendor,
              accounts: vendor.accounts.map((account) =>
                account.id === id ? { ...account, status } : account,
              ),
            }
          : vendor,
      ),
    );
  }
  async function perform(action: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
      setEditorRevision((value) => value + 1);
    } catch (cause) {
      console.warn("Connection update failed", cause);
      setError(
        zh
          ? "无法更新连接，请检查配置后重试。"
          : "Could not update this connection. Check its settings and retry.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function navigate(action: () => void) {
    if (editorBusy || busy) return;
    if (dirty) setPending(() => action);
    else action();
  }
  const rows: ConnectionRow[] = [
    ...profiles
      .filter(
        (profile) => !profile.connection || profile.connection.kind === "api",
      )
      .map<ConnectionRow>((profile) => ({
        kind: "api" as const,
        key: `api:${profile.id}`,
        profile,
        purpose: profile.purpose ?? "chat",
        name: profile.name,
        brand: profile.providerId ?? "custom",
        enabled: profile.enabled,
        count: profile.models.length,
        category: MODEL_PROVIDER_PRESETS.find(
          (item) => item.id === profile.providerId,
        )?.local
          ? "local"
          : "api",
      })),
    ...vendors.flatMap((vendor) =>
      vendor.accounts.map<ConnectionRow>((account) => ({
        kind: "account" as const,
        key: `account:${account.id}`,
        account,
        purpose: "chat" as const,
        name: account.label,
        brand: vendor.id,
        enabled: account.enabled,
        count: account.selectedModelIds.length,
        category: "account",
      })),
    ),
    ...connections.map<ConnectionRow>((connection) => ({
      kind: "cli" as const,
      key: `cli:${connection.id}`,
      connection,
      purpose: "chat" as const,
      name: connection.name,
      brand:
        adapters.find((item) => item.id === connection.adapterId)?.providerId ??
        connection.adapterId,
      enabled: connection.enabled,
      count: connection.models.length,
      category:
        connection.inspection?.account.subscription &&
        connection.inspection.account.state === "connected"
          ? "subscription"
          : "cli",
    })),
    {
      kind: "local",
      key: "local:embeddings",
      name: t("embeddingModels.onnx"),
      brand: "local",
      category: "local",
      purpose: "embedding",
      enabled: true,
      count: local.models.filter((model) => model.enabled).length,
    },
  ];
  const matching = rows.filter(
    (row) =>
      (filter === "all" || row.purpose === filter) &&
      matchesProvider(row, query),
  );
  // A local embedding row always exists, even before API, account and CLI
  // results arrive. Mounting it as a provisional selection starts unrelated
  // editors and requests. Retain the real selection on later refreshes.
  const visible = initial
    ? []
    : sourceOrder.flatMap((source) =>
        matching.filter((row) => row.category === source),
      );
  const current = selection
    ? visible.find((row) => row.key === selection)
    : visible[0];
  useEffect(() => {
    if (!loading && current?.kind === "local" && !selection)
      setSelection(current.key);
  }, [current?.key, loading, selection]);
  function openConnectionSettings() {
    if (current?.kind === "api") navigate(() => setEditingApi(current.profile));
    if (current?.kind === "cli")
      navigate(() => setEditingCli(current.connection));
  }
  function showNewProvider(key: string, purpose: "chat" | "embedding") {
    setQuery("");
    setFilter((previous) => (previous === "all" ? previous : purpose));
    setSelection(key);
  }
  function changeSearch(value: string) {
    if (current && matchesProvider(current, value)) {
      setSelection(current.key);
      setQuery(value);
      return;
    }
    navigate(() => {
      setSelection("");
      setQuery(value);
    });
  }
  const probes = useConnectionProbes(rows);
  const locked = busy || editorBusy;
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const showFilters = filtersExpanded || !!query || filter !== "all";
  const filterLabel = zh ? "搜索与筛选供应商" : "Search and filter providers";
  return (
    <SettingsSurface
      className="model-connections-v2 model-overview-page"
      locale={zh ? "zh-CN" : "en"}
    >
      <SettingsLeaveGuard
        dirty={dirty}
        busy={busy || editorBusy}
        onDiscard={() => {
          setDirty(false);
          setEditorRevision((value) => value + 1);
        }}
      />
      <SettingsPage
        title={zh ? "模型与账户" : "Models & accounts"}
        actions={
          <>
            <Tooltip
              content={
                zh
                  ? "向每个已启用的对话 API 发送一次测试请求，可能产生费用"
                  : "Send a test request to each enabled chat API. Charges may apply."
              }
            >
              <Button
                size="small"
                variant="outline"
                disabled={loading || !probes.available || probes.busy}
                onClick={() => void probes.all()}
              >
                <RefreshCw size={15} strokeWidth={1.75} />
                {probes.busy
                  ? zh
                    ? "测试中…"
                    : "Testing…"
                  : zh
                    ? "测试全部"
                    : "Test all"}
              </Button>
            </Tooltip>
            <Button
              size="small"
              variant="primary"
              disabled={locked}
              onClick={() => navigate(() => setAdding(true))}
            >
              <Plus size={15} strokeWidth={1.75} />
              {zh ? "新增供应商" : "Add provider"}
            </Button>
          </>
        }
      >
        {error && (
          <DialogNotice tone="error">
            {error}
            <Button
              variant="quiet"
              size="small"
              onClick={() => setReload((value) => value + 1)}
            >
              {zh ? "重试" : "Retry"}
            </Button>
          </DialogNotice>
        )}
        <div className="connection-switcher">
          {showFilters && (
            <div className="connection-filters">
              <Input
                label={zh ? "搜索供应商" : "Search providers"}
                hideLabel
                leftIcon={<Search size={14} />}
                placeholder={zh ? "搜索供应商" : "Search providers"}
                value={query}
                onChange={changeSearch}
                disabled={locked}
              />
              <Tabs
                size="small"
                variant="segment"
                value={filter}
                onValueChange={(next) =>
                  navigate(() => {
                    setFilter(next as typeof filter);
                    setSelection("");
                  })
                }
              >
                <TabsList aria-label={zh ? "类型" : "Type"}>
                  {(["all", "chat", "embedding"] as const).map((v, i) => (
                    <TabsTrigger disabled={locked} value={v} key={v}>
                      {
                        (zh
                          ? ["全部", "对话", "向量"]
                          : ["All", "Chat", "Embedding"])[i]
                      }
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          )}
          <Tabs
            className="studio-tabs"
            variant="underline"
            value={current?.key ?? ""}
            onValueChange={(key) => {
              if (key !== current?.key) navigate(() => setSelection(key));
            }}
          >
            <TabsList
              aria-label={zh ? "已配置的连接" : "Configured connections"}
            >
              {visible.map((item) => (
                <TabsTrigger key={item.key} value={item.key} disabled={locked}>
                  {item.kind === "local" ? (
                    <Cpu size={18} strokeWidth={1.75} />
                  ) : (
                    <ModelBrandIcon model={item.brand} size={18} />
                  )}
                  <span>{connectionLabel(item)}</span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <Tooltip content={filterLabel}>
            <IconButton
              variant="quiet"
              size="small"
              aria-label={filterLabel}
              aria-expanded={showFilters}
              disabled={locked}
              onClick={() =>
                navigate(() => {
                  if (showFilters) {
                    setQuery("");
                    setFilter("all");
                  }
                  setFiltersExpanded(!showFilters);
                })
              }
            >
              <Search size={15} />
            </IconButton>
          </Tooltip>
        </div>
        {current ? (
          <>
            <ModelOverview
              currentModel={currentModel}
              onCurrentModelChange={onCurrentModelChange}
              profiles={profiles}
              probes={probes}
              loading={loading}
              row={current}
              local={local}
              usageRef={setUsageHost}
              actions={
                current.kind !== "local" && (
                  <div className="model-connection-actions">
                    {current.kind === "cli" && onNavigateSettings && (
                      <Button
                        className="model-engine-link"
                        variant="quiet"
                        size="small"
                        disabled={busy || editorBusy}
                        onClick={() =>
                          onNavigateSettings(
                            "agent-launch",
                            engineTarget(current.connection.id, query, filter),
                          )
                        }
                      >
                        {copy("engine")}
                        <ArrowUpRight size={14} />
                      </Button>
                    )}
                    {current.kind !== "account" && (
                      <Button
                        className="model-provider-connection-settings"
                        variant="quiet"
                        size="small"
                        aria-haspopup="dialog"
                        disabled={busy || editorBusy}
                        onClick={openConnectionSettings}
                      >
                        <Settings2 size={14} />
                        {copy("configure")}
                      </Button>
                    )}
                    <Menu
                      label={zh ? "连接操作" : "Connection actions"}
                      triggerRef={connectionActionsRef}
                      size="compact"
                      popupAlign="end"
                      disabled={busy || editorBusy}
                      items={[
                        {
                          label: zh ? "重命名" : "Rename",
                          icon: Pencil,
                          onSelect: () =>
                            navigate(() => {
                              setRenaming(current);
                              setNewName(current.name);
                            }),
                        },
                        {
                          label: current.enabled
                            ? zh
                              ? "停用连接"
                              : "Disable connection"
                            : zh
                              ? "启用连接"
                              : "Enable connection",
                          icon: Power,
                          onSelect: () =>
                            navigate(() => {
                              void perform(() =>
                                current.kind === "api"
                                  ? services.models.setEnabled(
                                      current.profile.id,
                                      !current.enabled,
                                    )
                                  : current.kind === "account"
                                    ? services.accounts.setEnabled(
                                        current.account.id,
                                        !current.enabled,
                                      )
                                    : services.connections.save({
                                        ...current.connection,
                                        enabled: !current.enabled,
                                      }),
                              );
                            }),
                        },
                        {
                          label: zh ? "删除连接" : "Remove connection",
                          icon: Trash2,
                          separatorBefore: true,
                          onSelect: () => navigate(() => setRemoving(current)),
                        },
                      ]}
                    />
                  </div>
                )
              }
            />
            <main className="model-connection-detail" key={current.key}>

              {current.kind === "local" ? (
                <LocalEmbeddingModels {...local} />
              ) : current.kind === "api" ? (
                <ConnectionDetails
                  key={`${current.key}:${editorRevision}`}
                  profile={current.profile}
                  onChanged={onChanged}
                  onDirtyChange={setDirty}
                  onBusyChange={setEditorBusy}
                />
              ) : (
                <ManagedDetails
                  key={`${current.key}:${editorRevision}`}
                  row={current}
                  usageHost={usageHost}
                  busy={busy}
                  onPerform={perform}
                  onInspection={(id, inspection) =>
                    setConnections((items) =>
                      items.map((item) =>
                        item.id === id ? { ...item, inspection } : item,
                      ),
                    )
                  }
                  onAccountStatus={updateAccountStatus}
                  onDirtyChange={setDirty}
                  onMaintenanceBusyChange={setEditorBusy}
                  onNavigate={navigate}
                  adapter={
                    current.kind === "cli"
                      ? adapters.find(
                          (adapter) =>
                            adapter.id === current.connection.adapterId,
                        )
                      : undefined
                  }
                />
              )}
            </main>
          </>
        ) : !loading && (query.trim() || selection) ? (
          <div className="model-connections-empty">
            <span>{copy(selection ? "missing" : "noMatches")}</span>
            <Button
              variant="quiet"
              size="small"
              onClick={() => {
                setQuery("");
                setSelection("");
                setFilter("all");
              }}
            >
              {copy(selection ? "showProviders" : "clearSearch")}
            </Button>
          </div>
        ) : (
          <div className="model-connections-empty">
            <Cpu size={25} />
            <span>
              {loading
                ? zh
                  ? "正在加载…"
                  : "Loading…"
                : zh
                  ? "尚未添加供应商"
                  : "No providers yet"}
            </span>
          </div>
        )}
      </SettingsPage>
      {adding && (
        <ProviderDirectory
          vendors={vendors}
          adapters={adapters}
          initialPurpose={filter === "embedding" ? "embedding" : "chat"}
          onClose={() => setAdding(false)}
          onChoose={(next) => {
            setAdding(false);
            if (next.kind === "local")
              showNewProvider("local:embeddings", "embedding");
            else setChoice(next);
          }}
        />
      )}
      {renaming && (
        <Dialog
          open
          size="compact"
          title={zh ? "重命名连接" : "Rename connection"}
          returnFocusRef={connectionActionsRef}
          onOpenChange={(open) => {
            if (!open && !busy) setRenaming(undefined);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setRenaming(undefined)}
              >
                {zh ? "取消" : "Cancel"}
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={
                  busy || !newName.trim() || newName.trim() === renaming.name
                }
                onClick={async () => {
                  let saved = false;
                  await perform(async () => {
                    if (renaming.kind === "api")
                      await services.models.rename(
                        renaming.profile.id,
                        newName.trim(),
                      );
                    else if (renaming.kind === "account")
                      await services.accounts.rename(
                        renaming.account.id,
                        newName.trim(),
                      );
                    else
                      await services.connections.save({
                        ...renaming.connection,
                        name: newName.trim(),
                      });
                    saved = true;
                  });
                  if (saved) {
                    setSelection(renaming.key);
                    if (!matchesProvider({ ...renaming, name: newName }, query))
                      setQuery("");
                    setRenaming(undefined);
                  }
                }}
              >
                {zh ? "保存" : "Save"}
              </Button>
            </>
          }
        >
          {error && <DialogNotice tone="error">{error}</DialogNotice>}
          <Input
            label={zh ? "连接名称" : "Connection name"}
            value={newName}
            maxLength={200}
            autoFocus
            onChange={setNewName}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) {
                event.preventDefault();
                const dialog = event.currentTarget.closest('[role="dialog"]');
                dialog
                  ?.querySelector<HTMLButtonElement>(
                    ".yomni-dialog-footer .yomni-button-primary",
                  )
                  ?.click();
              }
            }}
          />
        </Dialog>
      )}
      {editingApi && (
        <ServiceProfileDialog
          profile={editingApi}
          purpose={editingApi.purpose ?? "chat"}
          connectionOnly
          onClose={() => setEditingApi(undefined)}
          onSaved={async (close) => {
            await refresh();
            setEditorRevision((value) => value + 1);
            if (close) setEditingApi(undefined);
          }}
        />
      )}
      {choice?.kind === "api" && (
        <ServiceProfileDialog
          profile={null}
          purpose={choice.purpose}
          initialPreset={choice.id}
          onClose={() => setChoice(undefined)}
          onSaved={async (close, id) => {
            await refresh();
            if (close) {
              showNewProvider(`api:${id}`, choice.purpose);
              setChoice(undefined);
            }
          }}
        />
      )}
      {(choice?.kind === "cli" || editingCli) && (
        <AgentConnectionEditor
          connection={editingCli ?? null}
          initialAdapter={choice?.kind === "cli" ? choice.adapter : undefined}
          onClose={(id) => {
            if (id && !editingCli) showNewProvider(`cli:${id}`, "chat");
            setChoice(undefined);
            setEditingCli(undefined);
          }}
          onSaved={refresh}
        />
      )}
      {choice?.kind === "account" && (
        <VendorLoginDialog
          vendor={choice.vendor}
          zh={zh}
          onClose={() => setChoice(undefined)}
          onDone={async (id) => {
            setChoice(undefined);
            await refresh();
            showNewProvider(`account:${id}`, "chat");
          }}
        />
      )}
      {pending && (
        <Dialog
          open
          size="compact"
          title={zh ? "放弃未保存的更改？" : "Discard unsaved changes?"}
          onOpenChange={(open) => {
            if (!open) setPending(undefined);
          }}
          footer={
            <>
              <Button variant="quiet" onClick={() => setPending(undefined)}>
                {zh ? "继续编辑" : "Keep editing"}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const next = pending;
                  setPending(undefined);
                  setDirty(false);
                  setEditorRevision((value) => value + 1);
                  next();
                }}
              >
                {zh ? "放弃更改" : "Discard"}
              </Button>
            </>
          }
        >
          {zh
            ? "当前连接的更改尚未保存。"
            : "Changes to this connection have not been saved."}
        </Dialog>
      )}
      {removing && (
        <Dialog
          open
          size="compact"
          title={zh ? "删除连接" : "Remove connection"}
          onOpenChange={(open) => {
            if (!open && !busy) setRemoving(undefined);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setRemoving(undefined)}
              >
                {t("settings.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    if (removing.kind === "api")
                      await services.models.delete(removing.profile.id);
                    else if (removing.kind === "account")
                      await services.accounts.remove(removing.account.id);
                    else
                      await services.connections.remove(removing.connection.id);
                    setSelection("");

                    setRemoving(undefined);
                  })
                }
              >
                {zh ? "删除" : "Remove"}
              </Button>
            </>
          }
        >
          {zh
            ? `删除“${removing.name}”？已有对话将保留。`
            : `Remove “${removing.name}”? Existing conversations will be kept.`}
        </Dialog>
      )}
    </SettingsSurface>
  );
}

function ManagedDetails({
  row,
  usageHost,
  busy,
  onPerform,
  onInspection,
  onAccountStatus,
  adapter,
  onDirtyChange,
  onMaintenanceBusyChange,
  onNavigate,
}: {
  row: Extract<ConnectionRow, { kind: "cli" | "account" }>;
  usageHost: HTMLDivElement | null;
  busy: boolean;
  onPerform(action: () => Promise<unknown>): Promise<void>;
  onInspection(id: string, inspection: ConnectionInspection): void;
  onAccountStatus(id: string, status: ModelAccountStatus): void;
  adapter?: ConnectionAdapterDescriptor | undefined;
  onDirtyChange(value: boolean): void;
  onMaintenanceBusyChange(value: boolean): void;
  onNavigate(action: () => void): void;
}) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const copy = useConnectionMaintenanceCopy();
  const zh = i18n.language.startsWith("zh");
  const [editingModel, setEditingModel] = useState("");
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [manualId, setManualId] = useState<string>();
  useEffect(() => {
    if (row.kind !== "cli") return;
    onDirtyChange(!!manualId?.trim());
    return () => onDirtyChange(false);
  }, [row.kind, manualId, onDirtyChange]);
  const inspection = row.kind === "cli" ? row.connection.inspection : undefined;
  const launchIssue = inspection?.connected === false &&
    (inspection.launchIssue === "CLI_EXECUTABLE_MISSING" || inspection.launchIssue === "CLI_COMMAND_NOT_RUNNABLE")
    ? inspection.launchIssue : undefined;
  const [cliStatus, setCliStatus] = useState<ModelAccountStatus | undefined>(
    inspection?.status,
  );
  const accountStatus = row.kind === "account" ? row.account.status : cliStatus;
  const [statusBusy, setStatusBusy] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [resetOffer, setResetOffer] =
    useState<ConnectionInspection["resetOffer"]>();
  const [resetBusy, setResetBusy] = useState(false);
  const [upgradeBusy, setUpgradeBusy] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<CliResetOutcome>();
  const [pendingReset, setPendingReset] = useState<string>();
  async function readStatus(refresh: boolean) {
    if (row.kind === "account")
      return services.accounts.usage(row.account.id, refresh);
    const inspection = await services.connections.inspect(row.connection.id);
    rememberCliStatus(services.connections, row.connection, inspection);
    onInspection(row.connection.id, inspection);
    setResetOffer(inspection.resetOffer);
    return inspection.status;
  }
  const applyStatus = (status: ModelAccountStatus | undefined) => {
    if (row.kind === "cli") setCliStatus(status);
    else if (status) onAccountStatus(row.account.id, status);
  };
  const unavailable = () => {
    setResetOffer(undefined);
    applyStatus({
      ...accountStatus,
      state: "unavailable",
      observedAt: accountStatus?.observedAt ?? 0,
      windows: accountStatus?.windows ?? [],
    });
  };
  async function refreshStatus() {
    setStatusBusy(true);
    try {
      applyStatus(await readStatus(true));
    } catch {
      unavailable();
    } finally {
      setStatusBusy(false);
    }
  }
  async function redeem(token: string) {
    if (row.kind !== "cli") return;
    setPendingReset(undefined);
    setResetFeedback(undefined);
    setResetBusy(true);
    onMaintenanceBusyChange(true);
    try {
      const result = await services.connections.redeemResetCredit(
        row.connection.id,
        token,
      );
      setResetFeedback(result);
    } catch {
      setResetFeedback("retry");
    } finally {
      await refreshStatus();
      setResetBusy(false);
      onMaintenanceBusyChange(false);
    }
  }
  useEffect(() => {
    let active = true;
    if (
      row.kind === "cli" &&
      row.connection.inspection?.status &&
      (!adapter?.capabilities.resetCredits ||
        recentlyInspected(services.connections, row.connection, Date.now()))
    )
      return;
    setStatusBusy(true);
    void readStatus(false)
      .then((value) => {
        if (active) applyStatus(value);
      })
      .catch(() => {
        if (active) unavailable();
      })
      .finally(() => {
        if (active) setStatusBusy(false);
      });
    return () => {
      active = false;
    };
  }, [row.key, adapter?.capabilities.resetCredits]);
  const account = row.kind === "account" ? row.account : undefined;
  const models = account
    ? account.models
    : row.kind === "cli"
      ? [
          ...new Set([
            ...row.connection.models,
            ...(row.connection.availableModels ?? []),
            ...(inspection?.models.map((item) => item.id) ?? []),
          ]),
        ].map((id) => ({
          id,
          name: inspection?.models.find((item) => item.id === id)?.name ?? id,
          contextWindow: 0,
          maxTokens: 0,
        }))
      : [];
  const enabled =
    account?.selectedModelIds ??
    (row.kind === "cli" ? row.connection.models : []);
  const [spec, setSpec] = useState("all");
  function matchesSize(id: string, limit: number) {
    const tokens = account?.modelBudgets?.[id]?.contextWindowTokens ?? limit;
    return (
      spec === "all" ||
      (tokens > 0 &&
        (spec === "large" ? tokens >= 1_000_000 : tokens < 1_000_000))
    );
  }
  const visibleModels = models
    .map((model, index) => ({ model, index }))
    .filter(
      ({ model }) =>
        (!enabledOnly || enabled.includes(model.id)) &&
        matchesSize(model.id, model.contextWindow) &&
        [
          model.id,
          model.name,
          account?.modelConfigurations?.[model.id]?.alias,
        ].some((value) =>
          value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
        ),
    );
  function addManualModel() {
    const id = manualId?.trim();
    if (row.kind !== "cli" || !id || busy) return;
    void onPerform(() =>
      services.connections.save({
        ...row.connection,
        models: [...new Set([...row.connection.models, id])],
        availableModels: [
          ...new Set([...(row.connection.availableModels ?? []), id]),
        ],
      }),
    );
  }
  return (
    <>
      {(row.kind === "account" ||
        inspection ||
        adapter?.capabilities.resetCredits) &&
        usageHost &&
        createPortal(
          <AccountUsage
            overview={{
              name: connectionLabel(row),
              brand: row.brand,
              enabled: row.enabled,
            }}
            status={accountStatus}
            connected={
              row.kind === "account"
                ? row.account.connected
                : inspection?.account.state === "connected"
            }
            busy={statusBusy || resetBusy}
            locale={zh ? "zh" : "en"}
            onRefresh={() => void refreshStatus()}
            resetCredits={
              accountStatus?.resetCredits || adapter?.capabilities.resetCredits
                ? {
                    label: copy("credits"),
                    expiresAt: (date) => copy("expires", { date }),
                    cardExpiresAt: (date) => copy("cardExpiry", { date }),
                    cardGrantedAt: (date) => copy("cardGranted", { date }),
                    noExpiry: copy("noExpiry"),
                    missingDetails: (count) =>
                      copy("missingResetDetails", { count }),
                    action: resetOffer && accountStatus?.state === "ready" && (
                      <Button
                        size="small"
                        disabled={
                          busy || statusBusy || resetBusy || upgradeBusy
                        }
                        loading={resetBusy}
                        onClick={() => {
                          if (resetOffer.retry) void redeem(resetOffer.token);
                          else setPendingReset(resetOffer.token);
                        }}
                      >
                        {copy(resetOffer.retry ? "retryCredit" : "useCredit")}
                      </Button>
                    ),
                    feedback: resetFeedback && (
                      <div
                        className="model-cli-maintenance-status"
                        role="status"
                      >
                        {copy(resetFeedback)}
                      </div>
                    ),
                  }
                : undefined
            }
          />,
          usageHost,
        )}
      {row.kind === "cli" && adapter?.capabilities.versionMaintenance && (
        <CliVersionMaintenance
          key={row.connection.executable}
          connection={row.connection}
          disabled={busy || resetBusy}
          onUpgradeBusyChange={(value) => {
            setUpgradeBusy(value);
            onMaintenanceBusyChange(value);
          }}
        />
      )}
      {pendingReset && (
        <Dialog
          open
          size="compact"
          title={copy("resetTitle")}
          onOpenChange={(open) => {
            if (!open) setPendingReset(undefined);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                onClick={() => setPendingReset(undefined)}
              >
                {t("settings.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => void redeem(pendingReset)}
              >
                {copy("useCredit")}
              </Button>
            </>
          }
        >
          {copy("resetDescription")}
        </Dialog>
      )}
      <section className="model-managed-catalog">
        {launchIssue && <DialogNotice tone="error">{copy(launchIssue)}</DialogNotice>}
        <ModelCatalogToolbar
          count={models.length}
          enabledCount={enabled.length}
          spec={account ? spec : undefined}
          onSpec={setSpec}
          query={query}
          onSearch={setQuery}
          enabledOnly={enabledOnly}
          onFilter={setEnabledOnly}
          disabled={!!editingModel || busy}
          adding={manualId !== undefined}
          onAdd={
            row.kind === "cli" && !launchIssue && adapter?.capabilities.manualModels
              ? () => setManualId("")
              : undefined
          }
          refreshing={refreshingModels}
          onRefresh={() =>
            onNavigate(() => {
              setRefreshingModels(true);
              void onPerform(() =>
                row.kind === "cli"
                  ? services.connections.inspect(row.connection.id)
                  : services.accounts.refresh(row.account.id),
              ).finally(() => setRefreshingModels(false));
            })
          }
        />
        {manualId !== undefined && (
          <div className="model-manual-entry">
            <Input
              label={zh ? "模型 ID" : "Model ID"}
              hideLabel
              autoFocus
              placeholder={zh ? "模型 ID" : "Model ID"}
              value={manualId}
              maxLength={200}
              disabled={busy}
              onChange={setManualId}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setManualId(undefined);
                }
                if (
                  event.key === "Enter" &&
                  !isImeComposing(event.nativeEvent)
                ) {
                  event.preventDefault();
                  addManualModel();
                }
              }}
            />
            <Button
              size="small"
              variant="primary"
              disabled={busy || !manualId.trim()}
              onClick={addManualModel}
            >
              {zh ? "添加" : "Add"}
            </Button>
            <Button
              size="small"
              variant="quiet"
              disabled={busy}
              onClick={() => setManualId(undefined)}
            >
              {zh ? "取消" : "Cancel"}
            </Button>
          </div>
        )}
        <div className="studio-catalog">
          <ModelCatalogHeader
            locale={zh ? "zh" : "en"}
            capabilities={row.kind === "cli"}
          />
          {visibleModels.map(({ model, index }, position) => {
            const native = inspection?.models.find(
              (item) => item.id === model.id,
            );
            const capabilities = [
              native?.images && (zh ? "图像" : "Vision"),
              (native?.reasoningOptions?.length ||
                native?.reasoningEfforts.some(
                  (effort) => effort !== "default" && effort !== "none",
                )) &&
                (zh ? "推理" : "Reasoning"),
              native?.supportsFastMode && (zh ? "快速" : "Fast"),
            ]
              .filter(Boolean)
              .join(" · ");
            const renderRow = (actions?: ReactNode) => (
              <ModelManagementRow
                id={model.id}
                position={position}
                catalog
                icon={<ModelGlyph i={index} />}
                name={
                  account?.modelConfigurations?.[model.id]?.alias || model.name
                }
                enabled={enabled.includes(model.id)}
                disabled={busy || !!launchIssue}
                metadata={
                  row.kind === "cli" ? (
                    <span className="yomni-model-capabilities">
                      {capabilities || "—"}
                    </span>
                  ) : (
                    <ModelCatalogLimits
                      locale={zh ? "zh" : "en"}
                      context={
                        account?.modelBudgets?.[model.id]
                          ?.contextWindowTokens ?? model.contextWindow
                      }
                      output={
                        account?.modelBudgets?.[model.id]?.maxOutputTokens ??
                        model.maxTokens
                      }
                    />
                  )
                }
                onEdit={
                  account
                    ? () =>
                        onNavigate(() =>
                          setEditingModel(
                            editingModel === model.id ? "" : model.id,
                          ),
                        )
                    : undefined
                }
                editLabel={zh ? "编辑模型" : "Edit model"}
                expanded={editingModel === model.id}
                actions={actions}
                onEnabledChange={(checked) =>
                  onNavigate(() => {
                    void onPerform(() => {
                      const ids = checked
                        ? [...enabled, model.id]
                        : enabled.filter((id) => id !== model.id);
                      return row.kind === "account"
                        ? services.accounts.setModels(row.account.id, ids)
                        : services.connections.save({
                            ...row.connection,
                            models: ids,
                          });
                    });
                  })
                }
              />
            );
            return (
              <div key={model.id}>
                {account && editingModel === model.id ? (
                  <AccountModelEditor
                    account={account}
                    model={account.models.find((item) => item.id === model.id)!}
                    busy={busy}
                    renderHeader={renderRow}
                    onDirtyChange={onDirtyChange}
                    onClose={() => setEditingModel("")}
                    onSave={async (configuration, budget) => {
                      await onPerform(async () => {
                        await services.accounts.configure(
                          account.id,
                          model.id,
                          configuration,
                          budget,
                        );
                        setEditingModel("");
                      });
                    }}
                  />
                ) : (
                  renderRow()
                )}
              </div>
            );
          })}
          {!visibleModels.length && (
            <div className="service-empty">
              {query || spec !== "all" || enabledOnly
                ? zh
                  ? "没有匹配的模型"
                  : "No matching models"
                : zh
                  ? "尚无模型，刷新列表以获取可用模型。"
                  : "Refresh to find available models."}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
