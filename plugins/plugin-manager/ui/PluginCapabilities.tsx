import type { PluginManifest } from "@yomni/contracts";
import { SettingsDisclosure } from "@yomni/ui/settings";
import { useTranslation } from "react-i18next";

/** Installation declarations, not a claim about current grants or live registrations. */
export function PluginCapabilities({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const provides = manifest.declarations?.provides;
  const consumes = manifest.declarations?.consumes;
  const groups = [
    [zh ? "提供：操作目录" : "Provides: operations", provides?.access],
    [zh ? "消费：操作目录" : "Consumes: operations", consumes?.access],
    [
      zh ? "提供：提示词段落" : "Provides: prompt sections",
      manifest.promptSections,
    ],
    [zh ? "提供：能力契约" : "Provides: capabilities", provides?.capabilities],
    [zh ? "提供：实现" : "Provides: providers", provides?.providers],
    [zh ? "消费：能力" : "Consumes: capabilities", consumes?.capabilities],
    [zh ? "提供：Command" : "Provides: commands", provides?.commands],
    [zh ? "提供：UI 入口" : "Provides: UI entries", provides?.ui],
    [zh ? "提供：插槽" : "Provides: slots", provides?.slots],
    [zh ? "提供：Kind" : "Provides: kinds", provides?.kinds],
    [
      zh ? "提供：权限定义" : "Provides: permission definitions",
      provides?.permissions,
    ],
    [zh ? "消费：Command" : "Consumes: commands", consumes?.commands],
    [zh ? "消费：插槽贡献" : "Consumes: slot contributions", consumes?.slots],
  ] as const;
  const permissions = [...new Set(manifest.permissions)];
  return (
    <section className="plugin-declarations">
      {!!permissions.length && (
        <SettingsDisclosure
          title={
            (zh ? "权限要求" : "Required permissions") +
            " · " +
            permissions.length
          }
        >
          <p>
            {zh
              ? "清单中的权限要求不代表已经授权。"
              : "Required permissions in the manifest may differ from current grants."}
          </p>
          <ul>
            {permissions.map((id) => (
              <li key={id}>
                <code>{id}</code>
              </li>
            ))}
          </ul>
        </SettingsDisclosure>
      )}
      {groups.map(([title, entries]) =>
        entries?.length ? (
          <SettingsDisclosure
            key={title}
            title={title + " · " + entries.length}
          >
            <ul>
              {entries.map((entry) => (
                <li key={entry.id}>
                  <code>{entry.id}</code>
                  {"mode" in entry && (
                    <span>
                      {entry.mode === "static"
                        ? zh
                          ? " · 静态文本"
                          : " · Static text"
                        : zh
                          ? " · 动态内容"
                          : " · Dynamic content"}
                    </span>
                  )}
                  {(("messagePresentation" in entry &&
                    entry.messagePresentation === true) ||
                    ("target" in entry &&
                      "content" in entry &&
                      entry.content.messagePresentation === true)) && (
                    <span>{zh ? " · 消息正文" : " · Message body"}</span>
                  )}
                  {"title" in entry && typeof entry.title === "string" && (
                    <> — {entry.title}</>
                  )}
                  {"reason" in entry && <span> — {entry.reason}</span>}
                  {"description" in entry &&
                    typeof entry.description === "string" && (
                      <span> — {entry.description}</span>
                    )}
                  <details>
                    <summary>{zh ? "完整声明" : "Full declaration"}</summary>
                    <pre
                      style={{
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {JSON.stringify(entry, null, 2)}
                    </pre>
                  </details>
                </li>
              ))}
            </ul>
          </SettingsDisclosure>
        ) : null,
      )}
      {!!Object.keys(manifest.requiresHost ?? {}).length && (
        <SettingsDisclosure
          title={zh ? "宿主兼容能力要求" : "Host compatibility requirements"}
        >
          <ul>
            {Object.entries(manifest.requiresHost ?? {}).map(
              ([id, version]) => (
                <li key={id}>
                  <code>{id}</code> @ {version}
                </li>
              ),
            )}
          </ul>
        </SettingsDisclosure>
      )}
      {!!manifest.contributions?.length && (
        <SettingsDisclosure
          title={
            (zh ? "运行贡献分类" : "Contributions") +
            " · " +
            manifest.contributions.length
          }
        >
          <ul>
            {manifest.contributions.map((value) => (
              <li key={value}>
                <code>{value}</code>
              </li>
            ))}
          </ul>
        </SettingsDisclosure>
      )}
    </section>
  );
}
