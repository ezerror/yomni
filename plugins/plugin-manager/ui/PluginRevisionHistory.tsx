import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PluginRevision, PluginStatus } from "@anypal/contracts";
import { PluginRevisionPreview } from "./PluginRevisionPreview";
import { Button } from "@anypal/ui/primitives";
import { DialogNotice } from "@anypal/ui/dialog";
import { usePluginActions } from "./plugin-api";

export function PluginRevisionHistory({
  item,
  busy,
  onReplace,
}: {
  item: PluginStatus;
  busy: boolean;
  onReplace(id: string): void;
}) {
  const { pluginRevisionApi } = usePluginActions();
  const { t } = useTranslation("core");
  const [records, setRecords] = useState<PluginRevision[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setRecords([]);
    setError("");
    void pluginRevisionApi.list(item.manifest.id).then(
      (value) => {
        if (live) setRecords(value);
      },
      (cause) => {
        if (live) setError(String(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [item.manifest.id, item.revisionId, busy]);
  return (
    <section>
      <h2>{t("plugins.revisions.title")}</h2>
      <p>{t("plugins.revisions.help")}</p>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
      {records.map((record) => (
        <details key={record.id} className="capability-row">
          <summary>
            {record.manifest?.version ?? record.id.slice(0, 8)} ·{" "}
            {t(`plugins.revisions.${record.status}`)}
            {record.id === item.revisionId
              ? ` · ${t("plugins.revisions.current")}`
              : ""}
          </summary>
          <p>{record.createdAt}</p>
          {record.status === "validated" && (
            <PluginRevisionPreview id={record.id} />
          )}
          {record.checks
            .filter((check) => !check.passed)
            .map((check, index) => (
              <pre key={index}>{check.detail}</pre>
            ))}
          {record.status === "validated" && record.id !== item.revisionId && (
            <Button
              variant="outline"
              disabled={busy || item.state === "active"}
              onClick={() => onReplace(record.id)}
            >
              {t("plugins.revisions.select")}
            </Button>
          )}
        </details>
      ))}
    </section>
  );
}
