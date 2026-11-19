import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccountModelEditor } from "./AccountModelEditor";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  AgentConnection,
  ConnectionAdapterDescriptor,
  ModelProfile,
  VendorAccount,
  VendorAccountProvider,
} from "@yomni/contracts";
import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import { Input } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { SettingsPage } from "@yomni/ui/settings";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { Menu } from "@yomni/ui/menu";
import {
  ModelManagementRow,
  ModelConnectionItem,
} from "@yomni/ui/model-controls";
import { AccountUsage } from "@yomni/ui/account-usage";
import type { ModelAccountStatus } from "@yomni/contracts";
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  RefreshCw,
  Cpu,
  Power,
} from "@yomni/ui/icons";
import { EmbeddingServiceSettingsPage } from "./EmbeddingServiceSettingsPage";
import { ConnectionDetails } from "./ConnectionDetails";
import { ProviderDirectory, type ProviderChoice } from "./ProviderDirectory";
import { ServiceProfileDialog } from "./ServiceProfileDialog";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { VendorLoginDialog } from "./VendorLoginDialog";
import "./models.css";
import "@yomni/ui/model-controls.css";
import "./model-connections.css";

interface Props {
  initialPage?: string | undefined;
  profiles: readonly ModelProfile[];
  onChanged(): Promise<void>;
  onNavigateSettings?: ((section: string) => void) | undefined;
}
type ConnectionRow = {
  key: string;
  name: string;
  brand: string;
  category: string;
  enabled: boolean;
  count: number;
} & (
  | { kind: "api"; profile: ModelProfile }
  | { kind: "cli"; connection: AgentConnection }
  | { kind: "account"; account: VendorAccount }
);

export function ModelSettingsPage({ initialPage, profiles, onChanged }: Props) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [page, setPage] = useState(
    initialPage === "embedding" ? "embedding" : "connections",
  );
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState("");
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
  const [renaming, setRenaming] = useState<ConnectionRow>();
  const [newName, setNewName] = useState("");
  const [editingCli, setEditingCli] = useState<AgentConnection>();
  const [removing, setRemoving] = useState<ConnectionRow>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [editorRevision, setEditorRevision] = useState(0);
  const [editorBusy, setEditorBusy] = useState(false);
  const [pending, setPending] = useState<() => void>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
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
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [reload, services, zh]);
  async function refresh() {
    await onChanged();
    setReload((value) => value + 1);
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
        (profile) =>
          profile.purpose !== "embedding" &&
          (!profile.connection || profile.connection.kind === "api"),
      )
      .map((profile) => ({
        kind: "api" as const,
        key: `api:${profile.id}`,
        profile,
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
      vendor.accounts.map((account) => ({
        kind: "account" as const,
        key: `account:${account.id}`,
        account,
        name: account.label,
        brand: vendor.id,
        enabled: account.enabled,
        count: account.selectedModelIds.length,
        category: "account",
      })),
    ),
    ...connections.map((connection) => ({
      kind: "cli" as const,
      key: `cli:${connection.id}`,
      connection,
      name: connection.name,
      brand:
        adapters.find((item) => item.id === connection.adapterId)?.providerId ??
        connection.adapterId,
      enabled: connection.enabled,
      count: connection.models.length,
      category: "cli",
    })),
  ];
  const current = rows.find((row) => row.key === selection) ?? rows[0];
  const visible = rows.filter((row) =>
    `${row.name} ${row.brand}`.toLowerCase().includes(query.toLowerCase()),
  );
  const nav = (
    <Tabs
      value={page}
      variant="underline"
      onValueChange={(next) => navigate(() => setPage(next))}
    >
      <TabsList aria-label={zh ? "模型页面" : "Model pages"}>
        <TabsTrigger value="connections">
          {zh ? "模型连接" : "Connections"}
        </TabsTrigger>
        <TabsTrigger value="embedding">
          {zh ? "向量模型" : "Embeddings"}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
  return (
    <div className="model-connections-v2">
      {page === "embedding" ? (
        <EmbeddingServiceSettingsPage
          profiles={profiles}
          onChanged={onChanged}
          navigation={nav}
        />
      ) : (
        <SettingsPage
          title={zh ? "模型" : "Models"}
          width="wide"
          actions={
            page === "connections" ? (
              <Button
                variant="primary"
                size="small"
                disabled={busy || editorBusy}
                onClick={() => navigate(() => setAdding(true))}
              >
                <Plus size={14} />
                {zh ? "添加连接" : "Add connection"}
              </Button>
            ) : undefined
          }
        >
          {nav}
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
          <div className="model-connections-layout">
            <aside className="model-connections-sidebar">
              <Input
                label={zh ? "搜索连接" : "Search connections"}
                hideLabel
                leftIcon={<Search size={14} />}
                placeholder={zh ? "搜索连接" : "Search connections"}
                value={query}
                onChange={setQuery}
              />
              <div
                className="model-connection-list"
                aria-label={zh ? "模型连接" : "Model connections"}
              >
                {visible.map((row) => (
                  <ModelConnectionItem
                    key={row.key}
                    name={row.name}
                    icon={<ModelBrandIcon model={row.brand} size={18} />}
                    count={row.count}
                    selected={current?.key === row.key}
                    disabled={busy || editorBusy}
                    locale={zh ? "zh" : "en"}
                    status={
                      !row.enabled
                        ? "disabled"
                        : row.kind === "account"
                          ? row.account.connected
                            ? "connected"
                            : "signed-out"
                          : row.kind === "cli"
                            ? row.connection.inspection?.account.state ===
                              "connected"
                              ? "connected"
                              : "configured"
                            : "configured"
                    }
                    onSelect={() => navigate(() => setSelection(row.key))}
                  />
                ))}
              </div>
              {!loading && !visible.length && (
                <div className="model-connections-empty">
                  {zh ? "没有连接" : "No connections"}
                </div>
              )}
            </aside>
            <main className="model-connection-detail">
              {current ? (
                <>
                  <header className="model-connection-detail-heading">
                    <ModelBrandIcon model={current.brand} size={29} />
                    <div>
                      <h2>{current.name}</h2>
                      <span>
                        {current.kind === "api"
                          ? new URL(current.profile.baseUrl).host
                          : current.kind === "account"
                            ? ""
                            : (adapters.find(
                                (adapter) =>
                                  adapter.id === current.connection.adapterId,
                              )?.name ?? "CLI")}
                      </span>
                    </div>
                    <div className="model-connection-actions">
                      <span className="model-connection-state-label">
                        {!current.enabled
                          ? zh
                            ? "已停用"
                            : "Disabled"
                          : current.kind === "account"
                            ? current.account.connected
                              ? zh
                                ? "已连接"
                                : "Connected"
                              : zh
                                ? "需要登录"
                                : "Sign-in required"
                            : current.kind === "cli" &&
                                current.connection.inspection?.account.state ===
                                  "connected"
                              ? zh
                                ? "已连接"
                                : "Connected"
                              : zh
                                ? "已配置"
                                : "Configured"}
                      </span>
                      <Menu
                        label={zh ? "连接操作" : "Connection actions"}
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
                          ...(current.kind !== "account"
                            ? [
                                {
                                  label: zh
                                    ? "编辑连接设置"
                                    : "Edit connection settings",
                                  icon: Pencil,
                                  onSelect: () =>
                                    navigate(() => {
                                      if (current.kind === "api")
                                        setEditingApi(current.profile);
                                      else setEditingCli(current.connection);
                                    }),
                                },
                              ]
                            : []),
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
                            onSelect: () =>
                              navigate(() => setRemoving(current)),
                          },
                        ]}
                      />
                    </div>
                  </header>
                  {current.kind === "api" ? (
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
                      busy={busy}
                      onPerform={perform}
                      onDirtyChange={setDirty}
                      onNavigate={navigate}
                      onConfigure={() => {
                        if (current.kind === "cli")
                          setEditingCli(current.connection);
                      }}
                    />
                  )}
                </>
              ) : (
                <div className="model-connections-empty">
                  <Cpu size={25} />
                  <span>
                    {loading
                      ? zh
                        ? "正在加载…"
                        : "Loading…"
                      : zh
                        ? "添加第一个模型连接"
                        : "Add your first connection"}
                  </span>
                  {!loading && (
                    <Button
                      variant="outline"
                      size="small"
                      onClick={() => setAdding(true)}
                    >
                      <Plus size={14} />
                      {zh ? "添加连接" : "Add connection"}
                    </Button>
                  )}
                </div>
              )}
            </main>
          </div>
        </SettingsPage>
      )}
      {adding && (
        <ProviderDirectory
          vendors={vendors}
          adapters={adapters}
          onClose={() => setAdding(false)}
          onChoose={(next) => {
            setAdding(false);
            setChoice(next);
          }}
        />
      )}
      {renaming && (
        <Dialog
          open
          size="compact"
          title={zh ? "重命名连接" : "Rename connection"}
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
                onClick={() =>
                  void perform(async () => {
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
                    setRenaming(undefined);
                  })
                }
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
              if (event.key === "Enter") {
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
          purpose="chat"
          initialPreset={choice.id}
          onClose={() => setChoice(undefined)}
          onSaved={async (close) => {
            await refresh();
            if (close) setChoice(undefined);
          }}
        />
      )}
      {(choice?.kind === "cli" || editingCli) && (
        <AgentConnectionEditor
          connection={editingCli ?? null}
          initialAdapter={choice?.kind === "cli" ? choice.adapter : undefined}
          onClose={() => {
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
          onDone={async () => {
            setChoice(undefined);
            await refresh();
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
    </div>
  );
}

function ManagedDetails({
  row,
  busy,
  onPerform,
  onConfigure,
  onDirtyChange,
  onNavigate,
}: {
  row: Extract<ConnectionRow, { kind: "cli" | "account" }>;
  busy: boolean;
  onPerform(action: () => Promise<unknown>): Promise<void>;
  onConfigure(): void;
  onDirtyChange(value: boolean): void;
  onNavigate(action: () => void): void;
}) {
  const services = useApplicationServices();
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [editingModel, setEditingModel] = useState("");
  const [accountStatus, setAccountStatus] = useState<
    ModelAccountStatus | undefined
  >(
    row.kind === "account"
      ? row.account.status
      : row.connection.inspection?.status,
  );
  const [statusBusy, setStatusBusy] = useState(false);
  const [nativeConnected, setNativeConnected] = useState(
    row.kind === "cli" &&
      row.connection.inspection?.account.state === "connected",
  );
  async function readStatus(refresh: boolean) {
    if (row.kind === "account")
      return services.accounts.usage(row.account.id, refresh);
    const inspection = await services.connections.inspect(row.connection.id);
    setNativeConnected(inspection.account.state === "connected");
    return inspection.status;
  }
  const unavailable = () =>
    setAccountStatus((value) => ({
      ...value,
      state: "unavailable",
      observedAt: value?.observedAt ?? 0,
      windows: value?.windows ?? [],
    }));
  useEffect(() => {
    let active = true;
    if (row.kind === "cli" && row.connection.inspection?.status) return;
    setStatusBusy(true);
    void readStatus(false)
      .then((value) => {
        if (active) setAccountStatus(value);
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
  }, [row.key]);
  const account = row.kind === "account" ? row.account : undefined;
  const models = account
    ? account.models
    : row.kind === "cli"
      ? (row.connection.availableModels ?? row.connection.models).map((id) => ({
          id,
          name: id,
          contextWindow: 0,
        }))
      : [];
  const enabled =
    account?.selectedModelIds ??
    (row.kind === "cli" ? row.connection.models : []);
  return (
    <>
      <AccountUsage
        status={accountStatus}
        connected={
          row.kind === "account" ? row.account.connected : nativeConnected
        }
        busy={statusBusy}
        locale={zh ? "zh" : "en"}
        onRefresh={() => {
          setStatusBusy(true);
          void readStatus(true)
            .then(setAccountStatus)
            .catch(unavailable)
            .finally(() => setStatusBusy(false));
        }}
      />
      <section>
        <header className="model-managed-toolbar">
          <span>
            {models.length} {zh ? "个模型" : "models"}
          </span>
          <Button
            variant="outline"
            size="small"
            disabled={busy || !!editingModel}
            onClick={() =>
              row.kind === "cli"
                ? onConfigure()
                : void onPerform(() =>
                    services.accounts.refresh(row.account.id),
                  )
            }
          >
            <RefreshCw size={14} />
            {zh ? "刷新模型" : "Refresh models"}
          </Button>
        </header>
        {models.map((model) => {
          const renderRow = (actions?: ReactNode) => (
            <ModelManagementRow
              id={model.id}
              name={
                account?.modelConfigurations?.[model.id]?.alias || model.name
              }
              icon={<ModelBrandIcon model={model.id} size={18} />}
              enabled={enabled.includes(model.id)}
              disabled={busy}
              metadata={
                model.contextWindow
                  ? new Intl.NumberFormat("en", {
                      notation: "compact",
                      maximumFractionDigits: 1,
                    }).format(model.contextWindow)
                  : undefined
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
      </section>
    </>
  );
}
