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
import { Switch } from "@yomni/ui/primitives";
import { ConnectionModels } from "./ConnectionModels";
import { ConnectionFields } from "./ConnectionFields";
import { Terminal, RefreshCw, SlidersHorizontal } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { DialogSection, DialogNotice } from "@yomni/ui/dialog";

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
      title={t("connections.title")}
      description={t("connections.description")}
      icon={<Terminal size={21} />}
      busy={busy}
      enabledCount={form.models.length}
      onClose={onClose}
      onSave={() =>
        void perform(async () => {
          await persist();
          onClose();
        })
      }
    >
      <DialogSection
        title={t("models.connection")}
        actions={
          <Button
            size="small"
            variant="quiet"
            aria-expanded={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            <SlidersHorizontal size={14} />
            {t("models.advanced")}
          </Button>
        }
      >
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
        <div className="cli-account-status">
          {info && (
            <span role="status">
              {t(
                info.account.state === "connected"
                  ? "connections.connected"
                  : "connections.signInRequired",
              )}{" "}
              · {info.account.label}
            </span>
          )}
          {info?.models.some((model) => model.supportsFastMode) && (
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
      </DialogSection>
      {info?.quota && <ConnectionQuota quota={info.quota} />}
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
