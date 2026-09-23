import { useEffect, useState } from "react";
import { Plus, Terminal, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AgentConnection } from "@modera/contracts";
import { AgentConnectionEditor } from "./AgentConnectionEditor";

export function AgentConnectionsSection({
  onChanged,
}: {
  onChanged(): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const [rows, setRows] = useState<readonly AgentConnection[]>([]);
  const [editing, setEditing] = useState<AgentConnection | null | undefined>();
  const [error, setError] = useState("");
  async function refresh() {
    setRows(await window.modera.connections.list());
    await onChanged();
  }
  useEffect(() => {
    void window.modera.connections
      .list()
      .then(setRows)
      .catch((e) => setError(String(e)));
  }, []);
  return (
    <section className="agent-connections-section">
      <header className="settings-heading">
        <div>
          <h2>{t("connections.title")}</h2>
          <p className="settings-description">{t("connections.description")}</p>
        </div>
        <button
          type="button"
          className="action-button"
          onClick={() => setEditing(null)}
        >
          <Plus size={15} />
          {t("connections.add")}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {rows.map((row) => (
        <article key={row.id} className="api-profile-card compact">
          <div className="api-profile-header api-profile-compact">
            <span className="api-brand">
              <Terminal size={20} />
            </span>
            <span className="api-profile-copy">
              <strong>{row.name}</strong>
              <small>
                {t(
                  row.authentication === "cli"
                    ? "connections.cliAuth"
                    : "connections.managedAuth",
                )}{" "}
                · {row.models.length} {t("api.models")}
              </small>
            </span>
            <div className="service-card-actions">
              <button
                aria-label={t("api.edit")}
                onClick={() => setEditing(row)}
              >
                <Pencil size={15} />
              </button>
              <button
                aria-label={t("api.delete")}
                onClick={() => {
                  void window.modera.connections
                    .remove(row.id)
                    .then(refresh)
                    .catch((e) => setError(String(e)));
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
            <button
              className="api-toggle"
              role="switch"
              aria-label={t("api.toggle", { name: row.name })}
              aria-checked={row.enabled}
              onClick={() => {
                void window.modera.connections
                  .save({ ...row, enabled: !row.enabled })
                  .then(refresh)
                  .catch((e) => setError(String(e)));
              }}
            >
              <span className="toggle-track" />
            </button>
          </div>
        </article>
      ))}
      {editing !== undefined && (
        <AgentConnectionEditor
          connection={editing}
          onClose={() => setEditing(undefined)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}
