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

function TechnicalContent({
  manifest,
  source,
}: {
  manifest: PluginManifest;
  source?: string | undefined;
}) {
  return (
    <div className="plugin-detail-technical">
      <div className="plugin-technical-id">
        <strong>{manifest.name}</strong>
        <span>
          {["v" + manifest.version, manifest.author, source]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <code>{manifest.id}</code>
      </div>
      {!manifest.bundle && <PluginCapabilities manifest={manifest} />}
    </div>
  );
}

export function PluginSummary({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const points = extensionPoints(manifest);
  if (!manifest.description && !points.length) return null;
  return (
    <div className="plugin-summary">
      {manifest.description && <p>{manifest.description}</p>}
      {!!points.length && (
        <div
          className="plugin-detail-locations"
          role="group"
          aria-label={zh ? "使用位置" : "Where to use it"}
        >
          {points.map(({ id, Icon, cn, en }) => (
            <span key={id}>
              <Icon size={14} />
              {zh ? cn : en}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function PluginInspection({
  manifest,
  installed,
  status,
  source,
}: {
  manifest: PluginManifest;
  installed: readonly PluginStatus[];
  status?: PluginStatus;
  source: string;
}) {
  return (
    <>
      <PluginAccessCatalog
        manifest={manifest}
        installed={installed}
        status={status}
      />
      <PluginInformation
        manifest={manifest}
        source={source}
        tools={status?.toolDefinitions ?? manifest.tools ?? []}
        skills={status?.skills ?? manifest.skills ?? []}
      />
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
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  if (!source && !tools.length && !skills.length) return null;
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
      {source && (
        <SettingsDisclosure title={zh ? "技术信息" : "Technical details"}>
          <TechnicalContent manifest={manifest} source={source} />
        </SettingsDisclosure>
      )}
    </div>
  );
}
