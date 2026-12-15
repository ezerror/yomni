import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";

import { useEffect, useState } from "react";
import { Search } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type ConfigurationScope,
  type ToolSettingsSnapshot,
  type ToolLoadingMode,
} from "@yomni/contracts";
import { Button, Input } from "@yomni/ui/primitives";
import { ManageItem } from "@yomni/ui/manage-item";
import { ToolLoadingSelect } from "@yomni/ui/tool-loading-select";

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
  const [query, setQuery] = useState("");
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
  const zh = i18n.language.startsWith("zh");
  const searchable = tools.length > 5;
  const displayTitle = (tool: (typeof tools)[number]) => {
    const title = localizeMetadata(tool.definition, i18n.language).title;
    // Drop a redundant MCP server prefix only when the suffix is a declared tool.
    const separator = title.indexOf(" / ");
    const suffix = title.slice(separator + 3);
    return separator >= 0 && fallbackTools?.includes(suffix) ? suffix : title;
  };
  const visible = tools.filter(
    (tool) =>
      !searchable ||
      displayTitle(tool).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section className="extension-tools">
      {showHeading && <h2>{t("plugins.toolPreferences")}</h2>}
      {searchable && (
        <Input
          className="connector-tool-search"
          label={zh ? "搜索工具" : "Search tools"}
          placeholder={zh ? "搜索工具" : "Search tools"}
          hideLabel
          leftIcon={<Search size={14} />}
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              query &&
              !event.nativeEvent.isComposing
            ) {
              event.stopPropagation();
              setQuery("");
            }
          }}
        />
      )}
      {!visible.length && (
        <p className="extension-empty">
          {zh ? "没有匹配的工具" : "No matching tools"}
        </p>
      )}
      {visible.map((tool) => (
        <div className="connector-tool-row" key={tool.definition.id}>
          <ManageItem
            variant="row"
            iconBare
            icon={null}
            density="compact"
            title={displayTitle(tool)}
            metadata={t(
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
                label={displayTitle(tool)}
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
