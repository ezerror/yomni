import { useEffect, useState } from "react";
import { Wrench } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type ConfigurationScope,
  type ToolSettingsSnapshot,
} from "@anypal/contracts";
import { Button, ManageItem } from "@anypal/ui";

export function ToolOverrides({
  owner,
  scope,
  disabled,
  toolIds,
}: {
  owner: string;
  scope: ConfigurationScope;
  disabled: boolean;
  toolIds?: readonly string[];
}) {
  const { t, i18n } = useTranslation("core");
  const [snapshot, setSnapshot] = useState<ToolSettingsSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setSnapshot(undefined);
    setError("");
    void window.pal.tools
      .settings(scope)
      .then((value) => {
        if (alive) setSnapshot(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
    };
  }, [owner, scope.projectId, scope.sessionId]);
  const tools =
    snapshot?.tools.filter(
      (tool) =>
        tool.owner === owner &&
        (!toolIds || toolIds.includes(tool.definition.id)),
    ) ?? [];
  if (!tools.length) return null;
  const change = async (id: string, enabled: boolean | null) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await window.pal.tools.setEnabled([id], enabled, false, scope);
      setSnapshot(await window.pal.tools.settings(scope));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="extension-tools">
      <h2>{t("plugins.toolPreferences")}</h2>
      {tools.map((tool) => (
        <div key={tool.definition.id}>
          <ManageItem
            variant="row"
            icon={<Wrench size={16} />}
            title={localizeMetadata(tool.definition, i18n.language).title}
            description={t(
              tool.source === "project"
                ? scope.projectId === "independent"
                  ? "plugins.conversation"
                  : "plugins.project"
                : tool.source === "global"
                  ? "plugins.global"
                  : "plugins.defaultValue",
            )}
            enabled={tool.enabled}
            disabled={disabled || busy}
            onEnabledChange={() =>
              void change(tool.definition.id, !tool.enabled)
            }
          />
          {scope.projectId !== null &&
            tool.override !== null &&
            tool.override !== undefined && (
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => void change(tool.definition.id, null)}
              >
                {t("plugins.inherit")}
              </Button>
            )}
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
