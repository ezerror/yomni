import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import type {
  AgentConnection,
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
} from "@yomni/contracts";
import { ModelServiceDialog } from "./ModelServiceDialog";
import { ConnectionQuota } from "./ConnectionQuota";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ConnectionModels } from "./ConnectionModels";
import { ConnectionFields } from "./ConnectionFields";
import { Terminal, RefreshCw, SlidersHorizontal } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import { Button, Switch } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";

export function AgentConnectionEditor({
  connection,
  onClose,
  onSaved,
}: {
  connection: AgentConnection | null;
  onClose(): void;
  onSaved(): Promise<void>;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [form, setForm] = useState<AgentConnectionInput>(
    connection ?? {
      name: "Codex CLI",
      adapterId: "codex",
      executable: "codex",
      authentication: "cli",
      enabled: true,
      models: [],
    },
  );
  const [adapters, setAdapters] = useState<
    readonly ConnectionAdapterDescriptor[]
  >([]);
  const descriptor = adapters.find((a) => a.id === form.adapterId);
  const [info, setInfo] = useState<ConnectionInspection | null>(
    connection?.inspection ?? null,
  );
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void services.connections
      .adapters()
      .then(setAdapters)
      .catch((cause) => {
        console.warn("Local CLI adapters unavailable", cause);
        setError(t("connections.loadFailed"));
      });
  }, []);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      console.warn("Local CLI operation failed", cause);
      setError(t("connections.operationFailed"));
    } finally {
      setBusy(false);
    }
  }
  async function persist() {
    const saved = await services.connections.save(form);
    setForm(saved);
    await onSaved();
    return saved;
  }
  async function inspect() {
    const saved = await persist();
    const result = await services.connections.inspect(saved.id);
    setInfo(result);
    setForm({
      ...saved,
      availableModels: [
        ...new Set([
          ...(saved.availableModels ?? []),
          ...result.models.map((m) => m.id),
        ]),
      ],
    });
    await onSaved();
  }
  return (
    <ModelServiceDialog
      title={
        form.id
          ? form.name || descriptor?.name || t("connections.title")
          : t("connections.title")
      }
      description={
        form.id
          ? [
              descriptor?.name !== form.name ? descriptor?.name : undefined,
              t(
                form.authentication === "cli"
                  ? "connections.cliAuth"
                  : "connections.managedAuth",
              ),
            ]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      icon={
        form.id && descriptor ? (
          <ModelBrandIcon model={descriptor.providerId} size={24} />
        ) : (
          <Terminal size={20} />
        )
      }
      busy={busy}
      onClose={onClose}
      onSave={() =>
        void perform(async () => {
          await persist();
          onClose();
        })
      }
    >
      <section className="cli-connection" aria-label={t("models.connection")}>
        <div className="cli-connection-toolbar">
          {info ? (
            <div
              className="cli-identity"
              role="status"
              data-state={info.account.state}
            >
              <span className="cli-state">
                {t(
                  info.account.state === "connected"
                    ? "connections.connected"
                    : "connections.signInRequired",
                )}
              </span>
              {info.account.label && (
                <span className="cli-account-label">{info.account.label}</span>
              )}
            </div>
          ) : (
            <h3>{t("models.connection")}</h3>
          )}
          <Button
            size="small"
            variant="quiet"
            aria-expanded={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            <SlidersHorizontal size={14} />
            {t("models.advanced")}
          </Button>
        </div>
        <ConnectionFields
          advanced={advanced}
          form={form}
          setForm={setForm}
          adapters={adapters}
          onIdentityChange={() => setInfo(null)}
        />
        {!descriptor?.capabilities.modelDiscovery && (
          <Button variant="outline" onClick={() => void perform(inspect)}>
            <RefreshCw size={14} />
            {t("connections.inspectOnly")}
          </Button>
        )}
        {form.authentication === "isolated-cli" && (
          <div className="service-header-tools">
            <Button
              variant="outline"
              onClick={() =>
                void perform(async () => {
                  const saved = await persist();
                  await services.connections.login(saved.id);
                })
              }
            >
              {t("connections.login")}
            </Button>
            <Button
              variant="outline"
              disabled={!form.id}
              onClick={() =>
                void perform(async () => {
                  await services.connections.cancelLogin(form.id!);
                })
              }
            >
              {t("connections.cancelLogin")}
            </Button>
            <Button
              variant="outline"
              disabled={!form.id}
              onClick={() =>
                void perform(async () => {
                  await services.connections.logout(form.id!);
                  await inspect();
                })
              }
            >
              {t("connections.logout")}
            </Button>
          </div>
        )}
        {(info?.quota ||
          info?.models.some((model) => model.supportsFastMode)) && (
          <div className="cli-account-controls">
            {info.quota && <ConnectionQuota quota={info.quota} />}
            {info.models.some((model) => model.supportsFastMode) && (
              <Switch
                showLabel
                label={t("models.allowFast")}
                checked={form.allowFastMode !== false}
                onCheckedChange={(allowFastMode) =>
                  setForm((current) => ({ ...current, allowFastMode }))
                }
              />
            )}
          </div>
        )}
      </section>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      <ConnectionModels
        key={form.adapterId}
        models={info?.models ?? []}
        available={form.availableModels ?? []}
        onAdd={(id) =>
          setForm((current) => ({
            ...current,
            availableModels: [
              ...new Set([...(current.availableModels ?? []), id]),
            ],
          }))
        }
        selected={form.models}
        providerId={descriptor?.providerId}
        busy={busy}
        onFetch={
          descriptor?.capabilities.modelDiscovery
            ? () => void perform(inspect)
            : undefined
        }
        manual={descriptor?.capabilities.manualModels ?? false}
        onChange={(models) => setForm((current) => ({ ...current, models }))}
      />
      {descriptor && !descriptor.capabilities.approvals && (
        <p className="settings-description">
          {t("connections.externalPermissions")}
        </p>
      )}
    </ModelServiceDialog>
  );
}
