import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";

import { useState } from "react";
import { RefreshCw } from "@anypal/ui/icons";
import type { CliInstallation } from "@anypal/contracts";
import { useTranslation } from "react-i18next";
export function CliDiscovery({
  adapterId,
  onFound,
}: {
  adapterId: string;
  onFound(path: string): void;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<readonly CliInstallation[]>([]);
  const [error, setError] = useState("");
  const selected = items.find((item) => item.adapterId === adapterId);
  return (
    <div className="cli-discovery">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            const found = await services.connections.discover();
            setItems(found);
            const match = found.find((item) => item.adapterId === adapterId);
            if (match?.executable) onFound(match.executable);
          } catch (error) {
            setError(String(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw size={14} className={busy ? "spin" : ""} />
        {t(busy ? "connections.scanning" : "connections.scan")}
      </button>
      {selected && (
        <small role="status">
          {selected.version || selected.error || t("connections.notFound")}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
