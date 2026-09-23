import { useEffect, useRef, useState } from "react";
import type {
  AgentConnection,
  AgentConnectionInput,
  ConnectionAdapterDescriptor,
  ConnectionInspection,
} from "@modera/contracts";
import { ConnectionModels } from "./ConnectionModels";
import { ConnectionFields } from "./ConnectionFields";
import { X, Terminal, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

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
  const dialog = useRef<HTMLDialogElement>(null);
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
    dialog.current?.showModal();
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
    <dialog
      className="model-service-dialog"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void perform(async () => {
            await persist();
            onClose();
          });
        }}
      >
        <header className="service-dialog-header">
          <span className="general-setting-icon">
            <Terminal size={20} />
          </span>
          <div className="service-dialog-title">
            <h2>{t("connections.title")}</h2>
            <p>{t("connections.description")}</p>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label={t("models.closeEditor")}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <fieldset className="service-dialog-body" disabled={busy}>
          <section className="service-connection-card">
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
            <button type="button" onClick={() => void perform(inspect)}>
              <RefreshCw size={14} />
              {t(
                descriptor?.capabilities.modelDiscovery
                  ? "connections.inspect"
                  : "connections.inspectOnly",
              )}
            </button>
            {form.authentication === "isolated-cli" && (
              <div className="service-header-tools">
                <button
                  type="button"
                  onClick={() =>
                    void perform(async () => {
                      const saved = await persist();
                      await window.modera.connections.login(saved.id);
                    })
                  }
                >
                  {t("connections.login")}
                </button>
                <button
                  type="button"
                  disabled={!form.id}
                  onClick={() =>
                    void perform(async () => {
                      await window.modera.connections.cancelLogin(form.id!);
                    })
                  }
                >
                  {t("connections.cancelLogin")}
                </button>
                <button
                  type="button"
                  disabled={!form.id}
                  onClick={() =>
                    void perform(async () => {
                      await window.modera.connections.logout(form.id!);
                      await inspect();
                    })
                  }
                >
                  {t("connections.logout")}
                </button>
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
          </section>
          {error && (
            <p role="alert" className="service-status error">
              {error}
            </p>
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
        <footer className="service-dialog-footer">
          <span className="muted">{t("connections.runtimeHint")}</span>
          <button type="submit" className="service-save" disabled={busy}>
            {t("models.saveService")}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
