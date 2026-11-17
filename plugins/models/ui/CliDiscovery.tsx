import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useState } from "react";
import { RefreshCw } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import type { CliInstallation } from "@yomni/contracts";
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
      <Button
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          setItems([]);
          try {
            const found = await services.connections.discover();
            setItems(found);
            const match = found.find((item) => item.adapterId === adapterId);
            if (match?.executable) onFound(match.executable);
          } catch (cause) {
            console.warn("Local CLI discovery failed", cause);
            setError(t("connections.scanFailed"));
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw size={14} className={busy ? "spin" : ""} />
        {t(busy ? "connections.scanning" : "connections.scan")}
      </Button>
      {selected && (
        <small role="status">
          {selected.executable
            ? selected.version || t("connections.found")
            : t("connections.notFound")}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
