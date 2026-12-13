import type { ReactNode } from "react";
import type {
  PluginManifest,
  PluginStatus,
  ToolDefinition,
  SkillDefinition,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { FileText } from "@yomni/ui/icons";
import { ToolIcon } from "./ToolIcon";
import { PluginCapabilities } from "./PluginCapabilities";
import { PluginAccessCatalog } from "./PluginAccessCatalog";
import { extensionPoints } from "./ExtensionPoints";
import { SettingsDisclosure } from "@yomni/ui/settings";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";

export function PluginPresentation({
  manifest,
  onBack,
  backLabel,
  cover,
  actions,
  installed,
  status,
  source,
}: {
  manifest: PluginManifest;
  onBack(): void;
  backLabel?: string;
  cover: ReactNode;
  actions?: ReactNode;
  installed?: readonly PluginStatus[] | undefined;
  status?: PluginStatus | undefined;
  source?: string;
}) {
  const { t, i18n } = useTranslation("core");
  const points = manifest.bundle ? [] : extensionPoints(manifest);
  const zh = i18n.language.startsWith("zh");
  return (
    <>
      <ExtensionDetailHeader
        title={manifest.name}
        description={manifest.description}
        backLabel={backLabel ?? t("extensions.back")}
        onBack={onBack}
        icon={cover}
        metadata={
          <>
            <span>v{manifest.version}</span>
            {manifest.author && <span>{manifest.author}</span>}
            {source && <span>{source}</span>}
            {!!points.length && (
              <span
                className="plugin-detail-locations"
                role="group"
                aria-label={zh ? "界面扩展" : "UI extensions"}
              >
                {points.map(({ id, Icon, cn, en }) => (
                  <span key={id}>
                    <Icon size={13} />
                    {zh ? cn : en}
                  </span>
                ))}
              </span>
            )}
          </>
        }
        actions={actions}
      />
      {!manifest.bundle && (
        <PluginAccessCatalog
          manifest={manifest}
          installed={installed}
          status={status}
        />
      )}
    </>
  );
}

export function PluginInformation({
  manifest,
  tools = manifest.tools ?? [],
  skills = manifest.skills ?? [],
  source,
}: {
  manifest: PluginManifest;
  tools?: readonly ToolDefinition[];
  skills?: readonly SkillDefinition[];
  source?: string;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  return (
    <div className="plugin-detail-resources">
      {!!tools.length && (
        <SettingsDisclosure
          title={(zh ? "工具" : "Tools") + " · " + tools.length}
        >
          {tools.map((tool) => (
            <details className="capability-row tool-capability" key={tool.id}>
              <summary>
                <ToolIcon name={tool.presentation?.icon} size={16} />
                <strong>{tool.title}</strong>
              </summary>
              <p>{tool.description}</p>
              <code>{tool.id}</code>
              <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
            </details>
          ))}
        </SettingsDisclosure>
      )}
      {!!skills.length && (
        <SettingsDisclosure
          title={(zh ? "技能" : "Skills") + " · " + skills.length}
        >
          {skills.map((entry) => (
            <div className="capability-row" key={entry.id}>
              <FileText size={16} />
              <div>
                <strong>{entry.name}</strong>
                <p>{entry.description}</p>
              </div>
            </div>
          ))}
        </SettingsDisclosure>
      )}
      <SettingsDisclosure
        className="plugin-detail-technical"
        title={zh ? "技术信息" : "Technical details"}
      >
        <dl className="extension-metadata">
          <dt>ID</dt>
          <dd>{manifest.id}</dd>
          <dt>{t("extensions.author")}</dt>
          <dd>{manifest.author ?? "—"}</dd>
          <dt>{t("extensions.version")}</dt>
          <dd>{manifest.version}</dd>
          {source && (
            <>
              <dt>{t("extensions.source")}</dt>
              <dd>{source}</dd>
            </>
          )}
        </dl>
        {!manifest.bundle && <PluginCapabilities manifest={manifest} />}
      </SettingsDisclosure>
    </div>
  );
}
