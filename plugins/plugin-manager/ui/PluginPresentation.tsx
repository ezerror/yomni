import { useState, useRef, type ReactNode } from "react";
import type {
  PluginManifest,
  PluginStatus,
  ToolDefinition,
  SkillDefinition,
} from "@yomni/contracts";
import { useTranslation } from "react-i18next";
import { Dialog } from "@yomni/ui/dialog";
import { Button } from "@yomni/ui/primitives";
import { Code2, FileText } from "@yomni/ui/icons";
import { ToolIcon } from "./ToolIcon";
import { PluginCapabilities } from "./PluginCapabilities";
import { PluginAccessCatalog } from "./PluginAccessCatalog";
import { extensionPoints } from "./ExtensionPoints";
import { SettingsDisclosure } from "@yomni/ui/settings";
import { ExtensionDetailHeader } from "@yomni/ui/extension-presentation";

function TechnicalDetails({
  manifest,
  source,
}: {
  manifest: PluginManifest;
  source?: string | undefined;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = zh ? "技术信息" : "Technical details";
  return (
    <>
      <Button
        ref={trigger}
        variant="quiet"
        size="small"
        className="plugin-technical-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Code2 size={14} /> {label}
      </Button>
      {open && (
        <Dialog
          open
          className="plugin-technical-dialog"
          icon={<Code2 size={16} />}
          title={label}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next)
              requestAnimationFrame(() =>
                trigger.current?.focus({ preventScroll: true }),
              );
          }}
        >
          <TechnicalContent manifest={manifest} source={source} />
        </Dialog>
      )}
    </>
  );
}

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
            {!manifest.bundle && (
              <TechnicalDetails manifest={manifest} source={source} />
            )}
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
