import { useEffect, useState } from "react";
import type {
  AgentConnection,
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
} from "@modera/contracts";
import { ConnectionModels } from "./ConnectionModels";
import { ConnectionFields } from "./ConnectionFields";
import { Terminal, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, DialogInset, DialogNotice } from "@modera/ui";

export function AgentConnectionEditor({
  connection,
  onClose,
  onSaved,
}: {
  connection: AgentConnection | null;
  onClose(): void;
  onSaved(): Promise<void>;
}) {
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
  const [info, setInfo] = useState<ConnectionInspection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void window.modera.connections
      .adapters()
      .then(setAdapters)
      .catch((e) => setError(String(e)));
  }, []);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(
              /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
              "",
            )
          : String(e),
      );
    } finally {
      setBusy(false);
    }
  }
  async function persist() {
    const saved = await window.modera.connections.save(form);
    setForm(saved);
    await onSaved();
    return saved;
  }
  async function inspect() {
    const saved = await persist();
    const result = await window.modera.connections.inspect(saved.id);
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
      description={t("connections.description")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footerStart={<span className="muted">{t("connections.runtimeHint")}</span>}
      footer={
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => void perform(async () => {
            await persist();
            onClose();
          })}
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
            <p className="settings-description">
              {t(
                form.authentication === "cli"
                  ? "connections.cliHint"
                  : "connections.managedHint",
              )}
            </p>
            <Button variant="outline" onClick={() => void perform(inspect)}>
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
                      await window.modera.connections.login(saved.id);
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
                      await window.modera.connections.cancelLogin(form.id!);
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
                      await window.modera.connections.logout(form.id!);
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
          {error && (
            <DialogNotice tone="error">
              {error}
            </DialogNotice>
          )}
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
