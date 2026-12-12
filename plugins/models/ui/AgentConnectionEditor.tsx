import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import type {
  AgentConnection,
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
} from "@yomni/contracts";
import { ConnectionModels } from "./ConnectionModels";
import { ConnectionFields } from "./ConnectionFields";
import { Terminal, RefreshCw } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogInset, DialogNotice } from "@yomni/ui/dialog";

export function AgentConnectionEditor({
  connection,
  onClose,
  onSaved,
  initialAdapter,
}: {
  connection: AgentConnection | null;
  onClose(savedId?: string): void;
  onSaved(): Promise<void>;
  initialAdapter?: ConnectionAdapterDescriptor | undefined;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [form, setForm] = useState<AgentConnectionInput>(
    connection ?? {
      name: initialAdapter?.name ?? "Codex CLI",
      adapterId: initialAdapter?.id ?? "codex",
      executable: initialAdapter?.executable ?? "codex",
      authentication: "cli",
      enabled: true,
      models: [],
    },
  );
  const [adapters, setAdapters] = useState<
    readonly ConnectionAdapterDescriptor[]
  >([]);
  const descriptor = adapters.find((a) => a.id === form.adapterId);
  const [info, setInfo] = useState<ConnectionInspection | null>(null);
  const [busy, setBusy] = useState(false);
  const [inspecting, setInspecting] = useState(false);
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
    <Dialog
      open
      className="model-service-dialog"
      size="wide"
      icon={<Terminal size={20} />}
      title={t("connections.title")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footer={
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              const saved = await persist();
              onClose(saved.id);
            })
          }
        >
          {t("models.saveService")}
        </Button>
      }
    >
      <fieldset className="service-dialog-body" disabled={busy}>
        <DialogInset className="service-connection-card">
          <ConnectionFields
            form={form}
            setForm={setForm}
            adapters={adapters}
            onIdentityChange={() => setInfo(null)}
          />
          <Button
            variant="outline"
            aria-busy={inspecting || undefined}
            onClick={() => {
              setInspecting(true);
              void perform(inspect).finally(() => setInspecting(false));
            }}
          >
            <RefreshCw size={14} />
            {t(
              descriptor?.capabilities.modelDiscovery
                ? "connections.inspect"
                : "connections.inspectOnly",
            )}
          </Button>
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
          {info && (
            <p role="status">
              {t(
                info.account.state === "connected"
                  ? "connections.connected"
                  : "connections.signInRequired",
              )}{" "}
              · {info.account.label}
            </p>
          )}
        </DialogInset>
        {error && <DialogNotice tone="error">{error}</DialogNotice>}
        <ConnectionModels
          key={form.adapterId}
          models={info?.models ?? []}
          available={form.availableModels ?? []}
          onAdd={(id) =>
            setForm({
              ...form,
              availableModels: [
                ...new Set([...(form.availableModels ?? []), id]),
              ],
            })
          }
          selected={form.models}
          manual={descriptor?.capabilities.manualModels ?? false}
          onChange={(models) => setForm({ ...form, models })}
        />
        {descriptor && !descriptor.capabilities.approvals && (
          <p className="settings-description">
            {t("connections.externalPermissions")}
          </p>
        )}
      </fieldset>
    </Dialog>
  );
}
