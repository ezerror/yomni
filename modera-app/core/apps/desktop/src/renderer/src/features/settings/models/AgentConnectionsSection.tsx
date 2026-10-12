import { useEffect, useRef, useState } from "react";
import { Terminal, Pencil, Trash2 } from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import type { AgentConnection } from "@modera/contracts";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { Button, ManageItem } from "@modera/ui";

export function AgentConnectionsSection({
  onChanged,
  addRequest,
}: {
  onChanged(): Promise<void>;
  addRequest: number;
}) {
  const { t } = useTranslation("core");
  const [rows, setRows] = useState<readonly AgentConnection[]>([]);
  const [editing, setEditing] = useState<AgentConnection | null | undefined>();
  const [error, setError] = useState("");
  const lastAddRequest = useRef(addRequest);
  useEffect(() => {
    if (addRequest !== lastAddRequest.current) setEditing(null);
    lastAddRequest.current = addRequest;
  }, [addRequest]);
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
      {error && <p role="alert">{error}</p>}
      {rows.map((row) => (
        <ManageItem
          key={row.id}
          icon={<Terminal size={20} />}
          title={row.name}
          description={`${t(row.authentication === "cli" ? "connections.cliAuth" : "connections.managedAuth")} · ${row.models.length} ${t("api.models")}`}
          onOpen={() => setEditing(row)}
          enabled={row.enabled}
          onEnabledChange={(enabled) => {
            void window.modera.connections
              .save({ ...row, enabled })
              .then(refresh)
              .catch((e) => setError(String(e)));
          }}
          actions={
            <>
              <Button
                variant="quiet"
                size="small"
                aria-label={t("api.edit")}
                onClick={() => setEditing(row)}
              >
                <Pencil size={15} />
              </Button>
              <Button
                variant="quiet"
                size="small"
                aria-label={t("api.delete")}
                onClick={() => {
                  void window.modera.connections
                    .remove(row.id)
                    .then(refresh)
                    .catch((e) => setError(String(e)));
                }}
              >
                <Trash2 size={15} />
              </Button>
            </>
          }
        />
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
