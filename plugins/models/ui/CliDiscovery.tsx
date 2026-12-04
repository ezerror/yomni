import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "@yomni/ui/icons";
import { Button } from "@yomni/ui/primitives";
import type { CliInstallation } from "@yomni/contracts";
import { useTranslation } from "react-i18next";
export function CliDiscovery({
  adapterId,
  executable,
  presetExecutable,
  onFound,
}: {
  adapterId: string;
  executable: string;
  presetExecutable?: string | undefined;
  onFound(path: string): void;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    command: string;
    installation: CliInstallation;
  }>();
  const [error, setError] = useState("");
  const request = useRef(0);
  const command = executable.trim();
  const override = command === presetExecutable ? undefined : command;
  const selected =
    result?.installation.adapterId === adapterId &&
    (result.command === command || result.installation.executable === command)
      ? result.installation
      : undefined;
  useEffect(() => {
    const current = ++request.current;
    setError("");
    setBusy(false);
    if (!command) return;
    const timer = setTimeout(() => {
      void services.connections
        .discover({ adapterId, executable: override, version: false })
        .then(
          ([installation]) => {
            if (request.current !== current || !installation) return;
            setResult((previous) =>
              previous?.installation.adapterId === adapterId &&
              previous.installation.executable === installation.executable &&
              previous.installation.version
                ? previous
                : { command, installation },
            );
          },
          (cause: unknown) => {
            if (request.current !== current) return;
            console.warn("Local CLI detection failed", cause);
            setError(t("connections.scanFailed"));
          },
        );
    }, 350);
    return () => {
      clearTimeout(timer);
      request.current++;
    };
  }, [adapterId, command, override, services, t]);
  async function scan() {
    const current = ++request.current;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const [installation] = await services.connections.discover({
        adapterId,
        executable: override,
      });
      if (request.current !== current || !installation) return;
      setResult({ command, installation });
      if (installation.executable) onFound(installation.executable);
    } catch (cause) {
      if (request.current !== current) return;
      console.warn("Local CLI discovery failed", cause);
      setError(t("connections.scanFailed"));
    } finally {
      if (request.current === current) setBusy(false);
    }
  }

  if (!presetExecutable && !selected && !error) return null;
  return (
    <div className="cli-discovery">
      {presetExecutable && (
        <Button
          variant="outline"
          disabled={busy || !command}
          aria-busy={busy || undefined}
          onClick={scan}
        >
          <RefreshCw size={14} />
          {t(busy ? "connections.scanning" : "connections.scan")}
        </Button>
      )}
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
