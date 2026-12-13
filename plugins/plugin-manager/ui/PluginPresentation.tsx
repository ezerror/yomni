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
import { ExtensionIcon } from "./ExtensionVisuals";
import { PluginCapabilities } from "./PluginCapabilities";
import { PluginAccessCatalog } from "./PluginAccessCatalog";
import { ExtensionPoints } from "./ExtensionPoints";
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
  cover?: ReactNode;
  actions?: ReactNode;
  installed?: readonly PluginStatus[] | undefined;
  status?: PluginStatus | undefined;
  source?: string;
}) {
  const { t } = useTranslation("core");
  return (
    <>
      <ExtensionDetailHeader
        title={manifest.name}
        description={manifest.description}
        backLabel={backLabel ?? t("extensions.back")}
        onBack={onBack}
        icon={
          cover || (
            <ExtensionIcon
              icon={manifest.icon}
              kind={manifest.kind === "skill" ? "skill" : "plugin"}
              large
              bare
            />
          )
        }
        metadata={
          <>
            <span>v{manifest.version}</span>
            {manifest.author && <span>{manifest.author}</span>}
            {source && <span>{source}</span>}
          </>
        }
        actions={actions}
      />
      {!cover && manifest.banner && (
        <img
          className="plugin-banner"
          src={manifest.banner}
          alt={manifest.name}
        />
      )}
      {!manifest.bundle && (
        <>
          <ExtensionPoints manifest={manifest} />
          <PluginAccessCatalog
            manifest={manifest}
            installed={installed}
            status={status}
          />
          <details className="plugin-technical-declarations">
            <summary>
              {t("plugins.technicalDeclarations", { defaultValue: "技术声明" })}
            </summary>
            <PluginCapabilities manifest={manifest} />
          </details>
        </>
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
    <>
      <section>
        <h2>
          SKILL <small>{skills.length}</small>
        </h2>
        {skills.length ? (
          skills.map((entry) => (
            <div className="capability-row" key={entry.id}>
              <FileText size={19} />
              <div>
                <strong>{entry.name}</strong>
                <p>{entry.description}</p>
              </div>
            </div>
          ))
        ) : (
          <p className="extension-empty">{t("extensions.noSkills")}</p>
        )}
      </section>
      <section>
        <h2>
          TOOL <small>{tools.length}</small>
        </h2>
        {tools.length ? (
          tools.map((tool) => (
            <details className="capability-row tool-capability" key={tool.id}>
              <summary>
                <ToolIcon name={tool.presentation?.icon} size={17} />
                <div>
                  <strong>{tool.title}</strong>
                  <small>{tool.id}</small>
                </div>
              </summary>
              <p>{tool.description}</p>
              <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
            </details>
          ))
        ) : (
          <p className="extension-empty">{t("extensions.noTools")}</p>
        )}
      </section>
      <section>
        <h2>{t("extensions.information")}</h2>
        {manifest.declarations && (
          <>
            <h3>{zh ? "提供的能力" : "Provided capabilities"}</h3>
            <ul>
              {manifest.declarations.provides?.capabilities?.map(
                (capability) => (
                  <li key={`${capability.id}@${capability.version}`}>
                    {capability.title} · v{capability.version}
                  </li>
                ),
              )}
              {manifest.declarations.provides?.providers?.map((provider) => (
                <li key={provider.id}>
                  {provider.title} · {provider.capability} v{provider.version}
                </li>
              ))}
              {manifest.declarations.provides?.commands?.map((command) => (
                <li key={command.id}>
                  {command.title} · <code>{command.id}</code>
                </li>
              ))}
              {manifest.declarations.provides?.ui?.map((ui) => (
                <li key={ui.id}>
                  {ui.description ?? ui.id} · {ui.slot}
                </li>
              ))}
              {manifest.declarations.provides?.slots?.map((slot) => (
                <li key={slot.id}>
                  {zh ? "插槽" : "Slot"} <code>{slot.id}</code> · {slot.kind.id}
                </li>
              ))}
            </ul>
            <h3>{zh ? "使用的能力" : "Used capabilities"}</h3>
            <ul>
              {manifest.declarations.consumes?.capabilities?.map(
                (capability) => (
                  <li key={`${capability.id}@${capability.version}`}>
                    <code>{capability.id}</code> · v{capability.version} ·{" "}
                    {capability.reason}
                  </li>
                ),
              )}
              {manifest.declarations.consumes?.slots?.map((entry) => (
                <li key={entry.id}>
                  {typeof entry.content.description === "string"
                    ? entry.content.description
                    : entry.id}
                  {" · "}
                  <code>
                    {"slot" in entry.target
                      ? entry.target.slot
                      : entry.target.kind}
                  </code>
                  {" · v"}
                  {entry.target.version}
                </li>
              ))}
              {manifest.declarations.consumes?.commands?.map((command) => (
                <li key={command.id}>
                  <code>{command.id}</code> · {command.reason}
                </li>
              ))}
            </ul>
          </>
        )}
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
          <dt>{t("extensions.permissions")}</dt>
          <dd>{manifest.permissions.join(", ") || "—"}</dd>
        </dl>
      </section>
    </>
  );
}
