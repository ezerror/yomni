import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import type {
  AgentConnection,
  CliVersionStatus,
} from "@yomni/contracts/model-cli";
import { Dialog } from "@yomni/ui/dialog";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { useConnectionMaintenanceCopy } from "./connection-maintenance-copy";

export function CliVersionMaintenance({
  connection,
  disabled,
  onUpgradeBusyChange,
}: {
  connection: AgentConnection;
  disabled: boolean;
  onUpgradeBusyChange(busy: boolean): void;
}) {
  const { connections } = useApplicationServices();
  const { t } = useTranslation("core");
  const copy = useConnectionMaintenanceCopy();
  const [initialVersion, setInitialVersion] = useState<string>();
  const [status, setStatus] = useState<CliVersionStatus>();
  const [busy, setBusy] = useState<"check" | "upgrade">();
  const [error, setError] = useState<"unavailable" | "upgradeFailed">();
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let active = true;
    void connections
      .discover({
        adapterId: connection.adapterId,
        executable: connection.executable,
      })
      .then(([installation]) => {
        if (active) setInitialVersion(installation?.version);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [connections, connection.adapterId, connection.executable]);

  async function check() {
    setBusy("check");
    setError(undefined);
    try {
      const result = await connections.checkVersion(connection.id);
      setStatus(result);
      setInitialVersion(result.installedVersion);
    } catch {
      setStatus(undefined);
      setError("unavailable");
    } finally {
      setBusy(undefined);
    }
  }

  async function upgrade() {
    const { installedVersion, latestVersion } = status ?? {};
    if (!status?.canUpgrade || !installedVersion || !latestVersion) return;
    setConfirming(false);
    setBusy("upgrade");
    onUpgradeBusyChange(true);
    setError(undefined);
    try {
      const result = await connections.upgrade(
        connection.id,
        installedVersion,
        latestVersion,
      );
      setStatus(result);
      setInitialVersion(result.installedVersion);
    } catch {
      setStatus(undefined);
      setInitialVersion(undefined);
      setError("upgradeFailed");
    } finally {
      setBusy(undefined);
      onUpgradeBusyChange(false);
    }
  }

  const manual = status?.state === "update-available" && !status.canUpgrade;
  const installed = status ? status.installedVersion : initialVersion;
  return (
    <section className="model-cli-maintenance" aria-label={copy("version")}>
      <div className="model-cli-maintenance-row">
        <div className="model-cli-maintenance-version">
          <strong>{copy("version")}</strong>
          {installed && <span>{installed}</span>}
        </div>
        <div className="model-cli-maintenance-actions">
          <Button
            size="small"
            disabled={disabled || !!busy}
            loading={busy === "check"}
            onClick={() => void check()}
          >
            {copy("checkVersion")}
          </Button>
          {status?.canUpgrade && (
            <Button
              size="small"
              variant="primary"
              disabled={disabled || !!busy}
              loading={busy === "upgrade"}
              onClick={() => setConfirming(true)}
            >
              {copy("upgrade")}
            </Button>
          )}
        </div>
      </div>
      {(status || error) && (
        <div className="model-cli-maintenance-status" role="status">
          {status?.latestVersion &&
            status.state === "update-available" &&
            copy("latest", { version: status.latestVersion })}
          {status && status.state !== "update-available" && copy(status.state)}
          {error && copy(error)}
          {manual && (
            <>
              <span>{copy("manual")}</span>
              <a
                href={status.releasesUrl}
                target="_blank"
                rel="noreferrer"
                data-open-external="true"
              >
                {copy("releases")}
              </a>
            </>
          )}
        </div>
      )}
      {confirming && (
        <Dialog
          open
          size="compact"
          title={copy("upgradeTitle")}
          onOpenChange={setConfirming}
          footer={
            <>
              <Button variant="quiet" onClick={() => setConfirming(false)}>
                {t("settings.cancel")}
              </Button>
              <Button variant="primary" onClick={() => void upgrade()}>
                {copy("upgrade")}
              </Button>
            </>
          }
        >
          {copy("upgradeDescription", { version: status?.latestVersion ?? "" })}
        </Dialog>
      )}
    </section>
  );
}
