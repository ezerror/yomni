import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  ModelSuppliersClient,
  type ModelSupplierSnapshot,
  type ModelSupplierSettings,
} from "@yomni/plugin-sdk/model-profiles";
import type { ModelProfile } from "@yomni/contracts";
import { MODEL_PROVIDER_PRESETS } from "@yomni/model-catalog";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Menu } from "@yomni/ui/menu";
import { ModelCard } from "@yomni/ui/model-card";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import {
  SupplierWorkspace,
  SupplierNavItem,
  SupplierHeader,
  SupplierUsage,
} from "@yomni/ui/model-supplier";
import { Search, Power, Trash2, Copy } from "@yomni/ui/icons";
import { ModelListEditor } from "./ModelListEditor";
import { SupplierAddDialog } from "./SupplierAddDialog";
import { SupplierConnectionDialog } from "./SupplierConnectionDialog";
import { SupplierModelDialog } from "./SupplierModelDialog";
import { supplierBrandId } from "./supplier-directory";
import { useModelCatalog } from "./useModelCatalog";
import "./supplier-settings.css";

export function SupplierSettings({
  profiles,
  addRequest,
  onChanged,
}: {
  profiles: readonly ModelProfile[];
  addRequest: number;
  onChanged(): Promise<void>;
}) {
  const services = useApplicationServices();
  const client = useMemo(() => new ModelSuppliersClient(services), [services]);
  const { t } = useTranslation("core");
  const [suppliers, setSuppliers] = useState<readonly ModelSupplierSnapshot[]>(
    [],
  );
  const [selected, setSelected] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [model, setModel] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lastAdd = useRef(addRequest);
  const generation = useRef(0);
  const { catalog } = useModelCatalog();
  async function reload() {
    const current = ++generation.current;
    const values = (await client.list()).filter(
      (s) => s.profile.purpose !== "embedding",
    );
    if (generation.current === current) {
      setSuppliers(values);
      setSelected((previous) =>
        values.some((s) => s.id === previous)
          ? previous
          : (values[0]?.id ?? ""),
      );
    }
  }
  useEffect(() => {
    void reload()
      .catch(() => setError(t("suppliers.loadFailed")))
      .finally(() => setLoading(false));
  }, [profiles]);
  useEffect(() => {
    if (lastAdd.current !== addRequest) setAdding(true);
    lastAdd.current = addRequest;
  }, [addRequest]);
  useEffect(() => {
    const supplier = suppliers.find((item) => item.id === selected);
    if (
      supplier?.kind !== "subscription" ||
      (supplier.quota && Date.now() - supplier.quota.observedAt < 60_000)
    )
      return;
    let active = true;
    void client
      .refresh(supplier)
      .then(() => {
        if (active) return reload();
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selected, client]);
  const current = suppliers.find((s) => s.id === selected);
  const filtered = suppliers.filter((s) =>
    [
      s.profile.name,
      s.profile.providerId,
      s.identity,
      ...(s.profile.availableModels ?? s.profile.models),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  async function perform(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await reload();
      await onChanged();
    } catch {
      setError(t("suppliers.updateFailed"));
    } finally {
      setBusy(false);
    }
  }
  async function configure(settings: ModelSupplierSettings) {
    if (!current) return;
    await client.configure(current, settings);
    await reload();
    await onChanged();
  }
  const status = (s: ModelSupplierSnapshot) =>
    !s.profile.enabled
      ? t("suppliers.disabled")
      : s.kind === "api"
        ? t("suppliers.configured")
        : !s.connected
          ? t("suppliers.signInRequired")
          : t("suppliers.connected");
  return (
    <>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      <SupplierWorkspace
        detailOpen={detailOpen}
        onBack={() => setDetailOpen(false)}
        backLabel={t("suppliers.backToSuppliers")}
        listLabel={t("suppliers.title")}
        listHeader={
          <Input
            label={t("suppliers.search")}
            hideLabel
            value={query}
            onChange={setQuery}
            leftIcon={<Search size={14} />}
            placeholder={t("suppliers.search")}
          />
        }
        list={
          filtered.length ? (
            filtered.map((s) => (
              <SupplierNavItem
                key={s.id}
                icon={
                  <ModelBrandIcon
                    model={supplierBrandId(s.profile.providerId ?? "")}
                    size={18}
                  />
                }
                title={s.profile.name}
                metadata={s.profile.models.length}
                selected={s.id === selected}
                status={
                  !s.profile.enabled
                    ? "disabled"
                    : s.connected === null
                      ? "configured"
                      : s.connected
                        ? "connected"
                        : "disconnected"
                }
                statusLabel={status(s)}
                onClick={() => {
                  setSelected(s.id);
                  setDetailOpen(true);
                  setError("");
                }}
              />
            ))
          ) : (
            <div className="supplier-empty-list">
              {t(
                loading
                  ? "suppliers.loading"
                  : query
                    ? "suppliers.noResults"
                    : "suppliers.empty",
              )}
            </div>
          )
        }
      >
        {current ? (
          <div className="supplier-detail-content" key={current.id}>
            <SupplierHeader
              icon={
                <ModelBrandIcon
                  model={supplierBrandId(current.profile.providerId ?? "")}
                  size={25}
                />
              }
              title={current.profile.name}
              {...(current.identity ? { identity: current.identity } : {})}
              {...(current.plan
                ? {
                    plan: [
                      current.product,
                      (current.plan === "prolite" ? "Pro Lite" : current.plan)
                        .replace(/[_-]/g, " ")
                        .replace(/\b[a-z]/g, (c) => c.toUpperCase()),
                    ]
                      .filter(Boolean)
                      .join(" "),
                  }
                : {})}
              subtitle={
                current.kind === "api"
                  ? current.profile.baseUrl
                  : t(
                      current.kind === "subscription"
                        ? "suppliers.cliAccount"
                        : "suppliers.accountLogin",
                    )
              }
              status={
                <span
                  className="supplier-connection-status"
                  data-connected={current.connected}
                >
                  {status(current)}
                </span>
              }
              actions={
                <>
                  <Button
                    variant="outline"
                    size="small"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    {t("suppliers.connectionSettings")}
                  </Button>
                  <Menu
                    size="compact"
                    label={t("suppliers.actions")}
                    disabled={busy}
                    items={[
                      ...(current.kind === "api"
                        ? [
                            {
                              label: t("api.copy"),
                              icon: Copy,
                              onSelect: () =>
                                void perform(() =>
                                  client.duplicate(
                                    current,
                                    t("api.copyName", {
                                      name: current.profile.name,
                                    }).slice(0, 80),
                                  ),
                                ),
                            },
                          ]
                        : []),
                      {
                        label: t(
                          current.profile.enabled
                            ? "suppliers.disable"
                            : "suppliers.enable",
                        ),
                        icon: Power,
                        onSelect: () =>
                          void perform(() =>
                            client.configure(current, {
                              enabled: !current.profile.enabled,
                            }),
                          ),
                      },
                      {
                        label: t("suppliers.remove"),
                        icon: Trash2,
                        separatorBefore: true,
                        onSelect: () => setRemoving(true),
                      },
                    ]}
                  />
                </>
              }
            />
            {current.kind !== "api" && (
              <SupplierAccountUsage supplier={current} />
            )}
            {!current.connected && current.kind !== "api" && (
              <div className="supplier-connection-notice">
                <DialogNotice>{t("suppliers.reconnectHint")}</DialogNotice>
                <Button
                  variant="outline"
                  size="small"
                  onClick={() => setAdding(true)}
                >
                  {t("suppliers.connectAccount")}
                </Button>
              </div>
            )}
            <div className="supplier-model-area">
              <ModelListEditor
                models={current.profile.models}
                available={
                  current.profile.availableModels ?? current.profile.models
                }
                busy={busy}
                searchName={(id) =>
                  current.profile.modelConfigurations?.[id]?.alias ||
                  current.profile.modelCatalog?.[id]?.name ||
                  catalog?.models.find(
                    (m) =>
                      m.providerId === current.profile.providerId &&
                      m.id === id,
                  )?.name ||
                  id
                }
                onChange={(ids) =>
                  void perform(() => client.configure(current, { models: ids }))
                }
                onFetch={() => void perform(() => client.refresh(current))}
                {...(current.kind === "api"
                  ? {
                      onCreate: (id: string) =>
                        void perform(() =>
                          client.configure(current, {
                            availableModels: [
                              ...new Set([
                                ...(current.profile.availableModels ??
                                  current.profile.models),
                                id,
                              ]),
                            ],
                            manualModels: [
                              ...new Set([
                                ...(current.profile.manualModels ?? []),
                                id,
                              ]),
                            ],
                            models: [
                              ...new Set([...current.profile.models, id]),
                            ],
                          }),
                        ),
                    }
                  : {})}
                row={(id, controls) => (
                  <ModelCard
                    key={id}
                    id={id}
                    density="compact"
                    title={
                      current.profile.modelConfigurations?.[id]?.alias ||
                      current.profile.modelCatalog?.[id]?.name ||
                      catalog?.models.find(
                        (m) =>
                          m.providerId === current.profile.providerId &&
                          m.id === id,
                      )?.name ||
                      id
                    }
                    icon={
                      <ModelBrandIcon
                        model={current.profile.providerId ?? id}
                        size={16}
                      />
                    }
                    enabled={controls.enabled}
                    disabled={busy}
                    onEnabledChange={controls.onToggle}
                    onConfigure={() => setModel(id)}
                    labels={{
                      edit: t("suppliers.configureModel"),
                      enabled: t("models.modelEnabled"),
                    }}
                  />
                )}
              />
            </div>
          </div>
        ) : (
          <div className="supplier-empty-detail">
            <p>{t(loading ? "suppliers.loading" : "suppliers.empty")}</p>
            <Button variant="outline" onClick={() => setAdding(true)}>
              {t("suppliers.add")}
            </Button>
          </div>
        )}
      </SupplierWorkspace>
      {adding && (
        <SupplierAddDialog
          onClose={() => setAdding(false)}
          onAdded={async (id) => {
            await reload();
            await onChanged();
            setSelected(id);
            setDetailOpen(true);
            setAdding(false);
          }}
        />
      )}
      {current && editing && (
        <SupplierConnectionDialog
          supplier={current}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            await reload();
            await onChanged();
          }}
        />
      )}
      {current && model && (
        <SupplierModelDialog
          key={current.id + model}
          supplier={current}
          model={model}
          onClose={() => setModel("")}
          onSave={configure}
        />
      )}
      {current && removing && (
        <Dialog
          open
          title={t("suppliers.remove")}
          onOpenChange={(open) => {
            if (!busy && !open) setRemoving(false);
          }}
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => setRemoving(false)}
              >
                {t("settings.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await client.remove(current);
                    setRemoving(false);
                    setDetailOpen(false);
                  })
                }
              >
                {t("suppliers.remove")}
              </Button>
            </>
          }
        >
          <DialogNotice>
            {t(
              current.kind === "subscription"
                ? "suppliers.unlinkHint"
                : "suppliers.removeHint",
              { name: current.profile.name },
            )}
          </DialogNotice>
        </Dialog>
      )}
    </>
  );
}

function SupplierAccountUsage({
  supplier,
}: {
  supplier: ModelSupplierSnapshot;
}) {
  const { t, i18n } = useTranslation("core");
  const quota = supplier.quota;
  const date = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const windowLabel = (minutes: number) =>
    minutes === 10080
      ? t("suppliers.weeklyLimit")
      : minutes % 60 === 0
        ? t("suppliers.hourLimit", { count: minutes / 60 })
        : t("suppliers.minuteLimit", { count: minutes });
  if (supplier.kind !== "subscription" && !quota) return null;
  return (
    <SupplierUsage
      title={t("suppliers.usage")}
      windows={
        quota?.windows.map((w) => ({
          label: windowLabel(w.minutes),
          remainingPercent: w.remainingPercent,
          valueLabel: t("suppliers.remainingPercent", {
            percent: Math.round(w.remainingPercent),
          }),
          ...(w.resetsAt
            ? {
                resetLabel: t("suppliers.resets", {
                  time: date.format(w.resetsAt),
                }),
              }
            : {}),
        })) ?? []
      }
      {...(quota?.balance === undefined
        ? {}
        : {
            balance: {
              label: t("models.creditBalance"),
              value: quota.balance + " credits",
            },
          })}
      {...(quota?.resetCredits === undefined
        ? {}
        : {
            resetCredits: {
              label: t("models.resetCredits"),
              value: quota.resetCredits,
            },
          })}
      {...(quota
        ? {
            updatedLabel: t("models.observedAt", {
              time: date.format(quota.observedAt),
            }),
          }
        : {
            state: "unavailable" as const,
            stateLabel: t("suppliers.usageUnavailable"),
          })}
    />
  );
}
