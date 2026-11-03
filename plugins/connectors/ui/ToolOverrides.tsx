import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import { Wrench } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type ConfigurationScope,
  type ToolSettingsSnapshot,
  type ToolLoadingMode,
} from "@anypal/contracts";
import { Button } from "@anypal/ui/primitives";
import { ManageItem } from "@anypal/ui/manage-item";
import { ToolLoadingSelect } from "@anypal/ui/tool-loading-select";

export function ToolOverrides({
  owner,
  scope,
  disabled,
  toolIds,
  revision,
  showHeading = true,
  fallbackTools,
}: {
  owner: string;
  scope: ConfigurationScope;
  disabled: boolean;
  toolIds?: readonly string[];
  revision?: string;
  showHeading?: boolean;
  fallbackTools?: readonly string[];
}) {
  const services = useApplicationServices();
  const { t, i18n } = useTranslation("core");
  const [snapshot, setSnapshot] = useState<ToolSettingsSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setSnapshot(undefined);
    setError("");
    void services.tools
      .settings({
        scope: {
          ...(scope.projectId ? { projectId: scope.projectId } : {}),
          ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
        },
      })
      .then((value) => {
        if (alive) setSnapshot(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
    };
  }, [owner, scope.projectId, scope.sessionId, revision]);
  const tools =
    snapshot?.tools.filter(
      (tool) =>
        !tool.managed &&
        tool.owner === owner &&
        (!toolIds || toolIds.includes(tool.definition.id)),
    ) ?? [];
  if (!tools.length)
    return fallbackTools?.length ? (
      <div className="extension-tool-names">
        {fallbackTools.map((name) => (
          <span key={name}>{name}</span>
        ))}
      </div>
    ) : null;
  const change = async (id: string, mode: ToolLoadingMode | null) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await services.tools
        .withScope({
          ...(scope.projectId ? { projectId: scope.projectId } : {}),
          ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
        })
        .setLoadingMode([id], mode);
      setSnapshot(
        await services.tools.settings({
          scope: {
            ...(scope.projectId ? { projectId: scope.projectId } : {}),
            ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
          },
        }),
      );
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="extension-tools">
      {showHeading && <h2>{t("plugins.toolPreferences")}</h2>}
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
            disabled={disabled || busy}
            actions={
              <ToolLoadingSelect
                label={localizeMetadata(tool.definition, i18n.language).title}
                value={tool.loadingMode ?? (tool.enabled ? "on-demand" : "off")}
                disabled={disabled || busy}
                onChange={(mode) => void change(tool.definition.id, mode)}
              />
            }
          />
          {scope.projectId !== null &&
            tool.loadingOverride !== null &&
            tool.loadingOverride !== undefined && (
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
      {error && (
        <p role="alert">
          {i18n.language.startsWith("zh")
            ? "工具设置更新失败，请重试。"
            : "Unable to update tool settings. Please retry."}
        </p>
      )}
    </section>
  );
}
