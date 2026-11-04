import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";

import { useEffect, useRef, useState } from "react";
import { Terminal, Pencil, Trash2 } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import type { AgentConnection } from "@anypal/contracts";
import { AgentConnectionEditor } from "./AgentConnectionEditor";
import { Button, IconButton } from "@anypal/ui/primitives";
import { ManageItem } from "@anypal/ui/manage-item";
import { SettingsEmptyState } from "@anypal/ui/settings";
import { DialogNotice } from "@anypal/ui/dialog";

export function AgentConnectionsSection({
  onChanged,
  addRequest,
}: {
  onChanged(): Promise<void>;
  addRequest: number;
}) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<readonly AgentConnection[]>([]);
  const [editing, setEditing] = useState<AgentConnection | null | undefined>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const lastAddRequest = useRef(addRequest);
  useEffect(() => {
    if (addRequest !== lastAddRequest.current) setEditing(null);
    lastAddRequest.current = addRequest;
  }, [addRequest]);
  async function refresh() {
    setRows(await services.connections.list());
    await onChanged();
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void services.connections
      .list()
      .then((value) => {
        if (active) setRows(value);
      })
      .catch((cause) => {
        console.warn("Local CLI catalog unavailable", cause);
        if (active) setError(t("connections.loadFailed"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload, t]);
  return (
    <section className="agent-connections-section">
      {error && (
        <DialogNotice tone="error">
          <span>{error}</span>
          <Button
            variant="quiet"
            onClick={() => setReload((value) => value + 1)}
          >
            {t("account.retry")}
          </Button>
        </DialogNotice>
      )}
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
      {rows.map((row) => (
        <ManageItem
          key={row.id}
          icon={<Terminal size={20} />}
          title={row.name}
          description={`${t(row.authentication === "cli" ? "connections.cliAuth" : "connections.managedAuth")} · ${row.models.length} ${t("api.models")}`}
          onOpen={() => setEditing(row)}
          enabled={row.enabled}
          onEnabledChange={(enabled) => {
            void services.connections
              .save({ ...row, enabled })
              .then(refresh)
              .catch((cause) => {
                console.warn("Local CLI update failed", cause);
                setError(t("connections.operationFailed"));
              });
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
                  void services.connections
                    .remove(row.id)
                    .then(refresh)
                    .catch((cause) => {
                      console.warn("Local CLI removal failed", cause);
                      setError(t("connections.operationFailed"));
                    });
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
