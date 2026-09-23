import { useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePluginSettings } from "./usePluginSettings";
import { ExtensionList } from "./ExtensionList";
import { PluginDetail } from "./PluginDetail";
import { McpDetail } from "./McpDetail";
import type { PluginManifest } from "@modera/contracts";
import { PluginTrustDialog } from "./PluginTrustDialog";
import "./plugins.css";
import { SettingsSelect } from "../SettingsSelect";
import { PluginMarketPage } from "./PluginMarketPage";
import { PluginUninstallDialog } from "./PluginUninstallDialog";

type Tab = "all" | "plugin" | "mcp" | "skill";
export function PluginSettingsPage({
  projectId,
}: {
  projectId: string;
}): React.JSX.Element {
  const [page, setPage] = useState<"installed" | "discover" | "updates">(
    "installed",
  );
  const { i18n } = useTranslation();
  const [manageId, setManageId] = useState<string>();
  const zh = i18n.language.startsWith("zh");
  return (
    <div>
      <nav
        className="market-navigation"
        aria-label={zh ? "插件管理" : "Plugin management"}
      >
        {(["discover", "installed", "updates"] as const).map((value) => (
          <button
            key={value}
            aria-current={page === value ? "page" : undefined}
            onClick={() => {
              setManageId(undefined);
              setPage(value);
            }}
          >
            {
              {
                discover: zh ? "发现" : "Discover",
                installed: zh ? "已安装" : "Installed",
                updates: zh ? "更新" : "Updates",
              }[value]
            }
          </button>
        ))}
      </nav>
      {page === "installed" ? (
        <InstalledPluginsPage projectId={projectId} initialId={manageId} />
      ) : (
        <PluginMarketPage
          key={page}
          projectId={projectId}
          updates={page === "updates"}
          onInstalled={(id) => {
            setManageId(id);
            setPage("installed");
          }}
        />
      )}
    </div>
  );
}
function InstalledPluginsPage({
  projectId,
  initialId,
}: {
  projectId: string;
  initialId?: string | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const { snapshot, mcp, busy, error, perform } = usePluginSettings(projectId);
  const [scope, setScope] = useState<"global" | "project">("project");
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [uninstallId, setUninstallId] = useState<string>();
  const [trust, setTrust] = useState<{
    token: string;
    manifest: PluginManifest;
    projectId: string | null;
    enabled: boolean | null;
  } | null>(null);
  const change = (
    item: (typeof snapshot.plugins)[number],
    target: string | null,
    next: boolean | null,
  ) =>
    void perform(async () => {
      if (
        (next ?? item.globalEnabled) &&
        item.manifest.kind !== "skill" &&
        !item.granted
      ) {
        const confirmation = await window.modera.plugins.prepareEnable(
          item.manifest.id,
          target,
          next,
        );
        setTrust({ ...confirmation, projectId: target, enabled: next });
      } else
        await window.modera.plugins.setEnabled(
          item.manifest.id,
          target,
          next,
        );
    });
  const [selected, setSelected] = useState<{
    kind: "plugin" | "mcp";
    id: string;
  } | null>(initialId ? { kind: "plugin", id: initialId } : null);
  const enabled = (item: (typeof snapshot.plugins)[number]) =>
    (scope === "global"
      ? item.globalEnabled
      : (item.projectOverride ?? item.globalEnabled)) && item.granted;
  const toggle = (item: (typeof snapshot.plugins)[number]) =>
    change(item, scope === "global" ? null : projectId, !enabled(item));
  const remove = (id: string) => {
    if (snapshot.plugins.some((item) => item.manifest.id === id)) {
      setUninstallId(id);
      return;
    }
    if (window.confirm(t("plugins.removeConfirm")))
      void perform(async () => {
        await window.modera.plugins.remove(id);
        setSelected(null);
      });
  };
  const detail =
    selected?.kind === "plugin"
      ? snapshot.plugins.find((item) => item.manifest.id === selected.id)
      : undefined;
  const counts = {
    all: snapshot.plugins.length + mcp.length,
    plugin: snapshot.plugins.filter((item) => item.manifest.kind !== "skill")
      .length,
    skill: snapshot.plugins.filter((item) => item.manifest.kind === "skill")
      .length,
    mcp: mcp.length,
  };
  // Search the plugin id as well: names are localized, so a user looking for a
  // builtin by its stable id ("openers") would otherwise find nothing once the
  // locale replaces the manifest name with its translation.
  const matches = (...fields: readonly (string | undefined)[]) =>
    fields
      .filter((field): field is string => typeof field === "string")
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  const plugins = snapshot.plugins.filter(
    (item) =>
      (tab === "all" || (item.manifest.kind ?? "plugin") === tab) &&
      matches(item.manifest.id, item.manifest.name, item.manifest.description),
  );
  const servers =
    tab === "all" || tab === "mcp"
      ? mcp.filter((item) => matches(item.name, item.url))
      : [];
  return (
    <section className="extension-manager">
      {snapshot.plugins
        .filter((item) => item.manifest.id === uninstallId)
        .map((item) => (
          <PluginUninstallDialog
            key={item.manifest.id}
            item={item}
            busy={busy}
            error={error}
            onCancel={() => setUninstallId(undefined)}
            onConfirm={() =>
              void perform(async () => {
                await window.modera.plugins.remove(item.manifest.id);
                setUninstallId(undefined);
                setSelected(null);
              })
            }
          />
        ))}
      {trust && (
        <PluginTrustDialog
          manifest={trust.manifest}
          project={trust.projectId !== null}
          busy={busy}
          onCancel={() => setTrust(null)}
          onConfirm={() =>
            void perform(async () => {
              const pending = trust;
              setTrust(null);
              await window.modera.plugins.setEnabled(
                pending.manifest.id,
                pending.projectId,
                pending.enabled,
                pending.token,
              );
            })
          }
        />
      )}
      {error && (
        <p role="alert" className="extension-error">
          {error}
        </p>
      )}
      {detail ? (
        <PluginDetail
          projectId={projectId}
          item={detail}
          enabled={enabled(detail)}
          scope={scope}
          busy={busy}
          onBack={() => setSelected(null)}
          onToggle={() => toggle(detail)}
          onInherit={() => change(detail, projectId, null)}
          onRemove={() => remove(detail.manifest.id)}
          onRestorePackage={(digest) => {
            void perform(() =>
              window.modera.plugins.market.rollback(
                detail.manifest.id,
                digest,
              ),
            );
          }}
          onReplaceRevision={(id) => {
            void perform(() => window.modera.plugins.revisions.replace(id));
          }}
        />
      ) : selected?.kind === "mcp" ? (
        <McpDetail
          key={selected.id}
          {...(mcp.find((item) => item.id === selected.id)
            ? { item: mcp.find((item) => item.id === selected.id)! }
            : {})}
          busy={busy}
          onBack={() => setSelected(null)}
          perform={perform}
        />
      ) : (
        <>
          <header className="extension-heading">
            <div>
              <h1>{t("plugins.title")}</h1>
              <p>{t("extensions.subtitle")}</p>
            </div>
            <div className="extension-add">
              <button
                className="extension-primary"
                aria-expanded={adding}
                onClick={() => setAdding(!adding)}
              >
                {t("extensions.add")}
                <ChevronDown size={14} />
              </button>
              {adding && (
                <div className="extension-add-menu">
                  <button
                    onClick={() => {
                      setAdding(false);
                      void perform(() =>
                        window.modera.plugins.market.importPackage(),
                      );
                    }}
                  >
                    {t("plugins.installPackage", {
                      defaultValue: "安装插件包…",
                    })}
                  </button>
                  <button
                    onClick={() => {
                      setAdding(false);
                      void perform(() =>
                        window.modera.plugins.importDirectory(),
                      );
                    }}
                  >
                    {t("plugins.import")}
                  </button>
                  <button
                    onClick={() => {
                      setAdding(false);
                      void perform(() =>
                        window.modera.plugins.importSkill(),
                      );
                    }}
                  >
                    {t("extensions.importSkill")}
                  </button>
                  <button
                    onClick={() => {
                      setAdding(false);
                      setSelected({ kind: "mcp", id: "new" });
                    }}
                  >
                    {t("extensions.addMcp")}
                  </button>
                </div>
              )}
            </div>
          </header>
          <div className="extension-toolbar">
            <div className="extension-tabs" role="tablist">
              {(["all", "plugin", "mcp", "skill"] as const).map((value) => (
                <button
                  key={value}
                  role="tab"
                  aria-selected={tab === value}
                  onClick={() => setTab(value)}
                >
                  {t(`extensions.tab.${value}`)} <small>{counts[value]}</small>
                </button>
              ))}
            </div>
            <label className="extension-search">
              <Search size={14} />
              <input
                aria-label={t("extensions.search")}
                placeholder={t("extensions.search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          </div>
          <div className="extension-scope">
            <SettingsSelect
              ariaLabel={t("extensions.scope")}
              value={scope}
              width="small"
              options={[
                { value: "project", label: t("plugins.project") },
                { value: "global", label: t("plugins.global") },
              ]}
              onChange={(value) => setScope(value as typeof scope)}
            />
            <span>{t("extensions.scopeHint")}</span>
          </div>
          {snapshot.errors.map((item) => (
            <div className="extension-load-error" key={item.id}>
              <div className="extension-error-content">
                <strong>{item.id}</strong>
                <span className="extension-error-badge">
                  {t("plugins.loadFailed", { defaultValue: "加载失败" })}
                </span>
                <p>
                  {item.message.includes("Plugin manifest changed")
                    ? t("plugins.manifestChanged", {
                        defaultValue:
                          "插件配置已更新，请移除后重新导入，再确认新的权限。",
                      })
                    : t("plugins.loadErrorHint", {
                        defaultValue:
                          "插件暂时无法加载，请查看详情或重新导入。",
                      })}
                </p>
                <details>
                  <summary>
                    {t("plugins.errorDetails", { defaultValue: "技术详情" })}
                  </summary>
                  <code>{item.message}</code>
                </details>
              </div>
              <button
                className="extension-error-remove"
                disabled={busy}
                onClick={() => remove(item.id)}
              >
                {t("plugins.remove")}
              </button>
            </div>
          ))}
          <ExtensionList
            plugins={plugins}
            servers={servers}
            busy={busy}
            enabled={enabled}
            onSelect={setSelected}
            onTogglePlugin={toggle}
            onToggleMcp={(item) =>
              void perform(() =>
                item.state === "connected"
                  ? window.modera.mcp.disconnect(item.id)
                  : window.modera.mcp.connect(item.id),
              )
            }
          />
          {!plugins.length && !servers.length && (
            <p className="extension-empty">{t("extensions.empty")}</p>
          )}
          {(tab === "mcp" || servers.length > 0) && (
            <p className="extension-footnote">{t("extensions.mcpScope")}</p>
          )}
        </>
      )}
    </section>
  );
}
