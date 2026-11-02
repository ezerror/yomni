import { workbenchServices } from "../../../services";
import { useEffect, useRef, useState } from "react";
import { Terminal, Pencil, Trash2 } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { AgentConnection } from "@anypal/contracts";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { Button, IconButton } from "@anypal/ui/primitives";
import { ManageItem } from "@anypal/ui/manage-item";
import { SettingsEmptyState } from "@anypal/ui/settings";

export function AgentConnectionsSection({
  onChanged,
  addRequest,
}: {
  onChanged(): Promise<void>;
  addRequest: number;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<readonly AgentConnection[]>([]);
  const [editing, setEditing] = useState<AgentConnection | null | undefined>();
  const [error, setError] = useState("");
  const lastAddRequest = useRef(addRequest);
  useEffect(() => {
    if (addRequest !== lastAddRequest.current) setEditing(null);
    lastAddRequest.current = addRequest;
  }, [addRequest]);
  async function refresh() {
    setRows(await workbenchServices().connections.list());
    await onChanged();
  }
  useEffect(() => {
    void workbenchServices()
      .connections.list()
      .then(setRows)
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);
  return (
    <section className="agent-connections-section">
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !rows.length && (
        <SettingsEmptyState
          title={zh ? "尚未添加本地 CLI" : "No local CLI connections"}
          description={
            zh
              ? "添加本机 CLI，配置可用模型与执行流程。"
              : "Add a local CLI to configure its models and execution flow."
          }
          actions={
            <Button variant="outline" onClick={() => setEditing(null)}>
              {t("connections.add")}
            </Button>
          }
        />
      )}
      {loading && (
        <p role="status">
          {zh ? "正在读取本地 CLI…" : "Loading local CLI connections…"}
        </p>
      )}
      {rows.map((row) => (
        <ManageItem
          key={row.id}
          icon={<Terminal size={20} />}
          title={row.name}
          description={`${t(row.authentication === "cli" ? "connections.cliAuth" : "connections.managedAuth")} · ${row.models.length} ${t("api.models")}`}
          onOpen={() => setEditing(row)}
          enabled={row.enabled}
          onEnabledChange={(enabled) => {
            void workbenchServices()
              .connections.save({ ...row, enabled })
              .then(refresh)
              .catch((e) => setError(String(e)));
          }}
          actions={
            <>
              <IconButton
                variant="quiet"
                size="small"
                aria-label={t("api.edit")}
                onClick={() => setEditing(row)}
              >
                <Pencil size={15} />
              </IconButton>
              <IconButton
                data-tone="danger"
                variant="quiet"
                size="small"
                aria-label={t("api.delete")}
                onClick={() => {
                  void workbenchServices()
                    .connections.remove(row.id)
                    .then(refresh)
                    .catch((e) => setError(String(e)));
                }}
              >
                <Trash2 size={15} />
              </IconButton>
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
