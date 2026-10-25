import { readPluginCatalog } from "../../../app/plugin-catalog";
import { useState } from "react";
import { ChevronDown, Globe2, Search } from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";
import {
  Button,
  CollectionToolbar,
  DialogNotice,
  Dialog,
  Input,
  Select,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@anypal/ui";
import { PluginConfigurationNotice } from "./PluginConfigurationNotice";
import { usePluginSettings } from "./usePluginSettings";
import { ExtensionList } from "./ExtensionList";
import { PluginDetail } from "./PluginDetail";
import { McpDetail } from "./McpDetail";
import type { PluginManifest, PluginInstallPlan } from "@anypal/contracts";
import { PluginInstallDialog } from "./PluginInstallDialog";
import {
  PluginPackagePreparationDialog,
  usePluginPackagePreparation,
} from "./PluginPackagePreparation";
import { PluginTrustDialog } from "./PluginTrustDialog";
import "./plugins.css";
import { PluginMarketPage } from "./PluginMarketPage";
import { PluginUninstallDialog } from "./PluginUninstallDialog";
import { PluginOperationNotice } from "./PluginOperationNotice";
import { SettingsPage } from "@anypal/ui/settings";
import { newlyInstalledPlugins } from "./plugin-install-result";
import {
  pluginApi,
  pluginMarketApi,
  pluginRevisionApi,
} from "../../../app/plugin-api";

type Tab = "all" | "plugin" | "mcp" | "skill";
export function PluginSettingsPage({
  projectId,
  sessionId,
  initialPluginId,
}: {
  projectId: string;
  sessionId?: string | undefined;
  initialPluginId?: string | undefined;
}): React.JSX.Element {
  const [page, setPage] = useState<"installed" | "discover" | "updates">(
    "installed",
  );
  const { i18n } = useTranslation();
  const [manageId, setManageId] = useState<string | undefined>(initialPluginId);
  const [installedIds, setInstalledIds] = useState<string[]>([]);
  const zh = i18n.language.startsWith("zh");
  return (
    <div className="plugin-settings-view">
      <header className="plugin-workbench-header">
        <div className="plugin-workbench-navigation">
          <strong>{zh ? "插件" : "Plugins"}</strong>
          <Tabs
            variant="quiet"
            value={page}
            onValueChange={(value) => {
              setManageId(undefined);
              setPage(value as typeof page);
            }}
          >
            <TabsList aria-label={zh ? "插件管理" : "Plugin management"}>
              <TabsTrigger value="discover">
                {zh ? "发现" : "Discover"}
              </TabsTrigger>
              <TabsTrigger value="installed">
                {zh ? "已安装" : "Installed"}
              </TabsTrigger>
              <TabsTrigger value="updates">
                {zh ? "更新" : "Updates"}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </header>
      {page === "installed" ? (
        <InstalledPluginsPage
          projectId={projectId}
          sessionId={sessionId}
          initialId={manageId}
          installedIds={installedIds}
          onInstallPromptDone={() => setInstalledIds([])}
        />
      ) : (
        <PluginMarketPage
          key={page}
          projectId={projectId}
          updates={page === "updates"}
          onInstalled={(id, prompt = false) => {
            setInstalledIds(prompt && id ? [id] : []);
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
  sessionId,
  initialId,
  installedIds,
  onInstallPromptDone,
}: {
  projectId: string;
  sessionId?: string | undefined;
  initialId?: string | undefined;
  installedIds: string[];
  onInstallPromptDone(): void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const [scope, setScope] = useState<"global" | "project">(
    projectId === "independent" && !sessionId ? "global" : "project",
  );
  const { snapshot, mcp, busy, errorCause, clearError, perform } =
    usePluginSettings(projectId, sessionId, scope);
  const configurationScope = {
    projectId: scope === "global" ? null : projectId,
    ...(sessionId ? { sessionId } : {}),
  };
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [uninstallId, setUninstallId] = useState<string>();
  const [localInstallPlan, setLocalInstallPlan] = useState<PluginInstallPlan>();
  const packagePreparation = usePluginPackagePreparation();
  const [uninstallError, setUninstallError] = useState("");
  const [reimportId, setReimportId] = useState<string>();
  const [reimportError, setReimportError] = useState("");
  const [importedIds, setImportedIds] = useState<string[]>([]);
  const [globalChange, setGlobalChange] = useState<{
    id: string;
    enabled: boolean;
  } | null>(null);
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
        const confirmation = await pluginApi.prepareEnable(
          item.manifest.id,
          target,
          next,
          sessionId,
        );
        setTrust({ ...confirmation, projectId: target, enabled: next });
      } else
        await pluginApi.setEnabled(
          item.manifest.id,
          target,
          next,
          undefined,
          sessionId,
        );
    });
  const [selected, setSelected] = useState<{
    kind: "plugin" | "mcp";
    id: string;
  } | null>(initialId ? { kind: "plugin", id: initialId } : null);
  const enabled = (item: (typeof snapshot.plugins)[number]) =>
    (scope === "global" || item.manifest.activationScope === "global"
      ? item.globalEnabled
      : item.manifest.kind === "skill"
        ? item.effectiveEnabled
        : (item.projectOverride ?? item.globalEnabled)) && item.granted;
  const toggle = (item: (typeof snapshot.plugins)[number]) => {
    if (scope === "project" && item.manifest.activationScope === "global") {
      setGlobalChange({ id: item.manifest.id, enabled: !enabled(item) });
      return;
    }
    change(
      item,
      scope === "global" || item.manifest.activationScope === "global"
        ? null
        : projectId,
      !enabled(item),
    );
  };
  const globalChangeItem = snapshot.plugins.find(
    (item) => item.manifest.id === globalChange?.id,
  );
  const installPromptItem = snapshot.plugins.find((item) =>
    [...installedIds, ...importedIds].includes(item.manifest.id),
  );
  const dismissInstallPrompt = () => {
    setImportedIds([]);
    onInstallPromptDone();
  };
  const importPlugin = (action: () => Promise<void | PluginInstallPlan>) =>
    void perform(async () => {
      setImportedIds(
        await newlyInstalledPlugins(
          async () => {
            const plan = await action();
            if (plan) setLocalInstallPlan(plan);
          },
          () => readPluginCatalog(null),
        ),
      );
    });
  const remove = (id: string) => {
    setUninstallError("");
    setUninstallId(id);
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
    <SettingsPage
      className="extension-manager"
      title={i18n.language.startsWith("zh") ? "已安装" : "Installed"}
      description={t("extensions.subtitle")}
      actions={
        !detail && !selected ? (
          <div className="extension-add">
            <Button
              variant="primary"
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              {t("extensions.add")}
              <ChevronDown size={14} />
            </Button>
            {adding && (
              <div className="extension-add-menu">
                <Button
                  variant="quiet"
                  onClick={() => {
                    setAdding(false);
                    importPlugin(packagePreparation.importPackage);
                  }}
                >
                  {t("plugins.installPackage", { defaultValue: "安装插件包…" })}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    setAdding(false);
                    importPlugin(() => pluginApi.importDirectory());
                  }}
                >
                  {t("plugins.import")}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    setAdding(false);
                    void perform(() =>
                      pluginApi.importSkill(undefined, configurationScope),
                    );
                  }}
                >
                  {t("extensions.importSkill")}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    setAdding(false);
                    setSelected({ kind: "mcp", id: "new" });
                  }}
                >
                  {t("extensions.addMcp")}
                </Button>
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      <PluginOperationNotice
        cause={errorCause}
        locale={i18n.language}
        onClose={clearError}
      />
      {packagePreparation.pending && (
        <PluginPackagePreparationDialog
          progress={packagePreparation.progress}
          cancel={packagePreparation.cancel}
          zh={i18n.language.startsWith("zh")}
        />
      )}
      {localInstallPlan && (
        <PluginInstallDialog
          installed={snapshot.plugins}
          plan={localInstallPlan}
          busy={busy}
          error=""
          onCancel={() => {
            void pluginMarketApi
              .discardInstallPlan(localInstallPlan.token)
              .catch(() => {});
            setLocalInstallPlan(undefined);
          }}
          onConfirm={() =>
            void perform(async () => {
              await pluginMarketApi.confirmInstall(localInstallPlan.token);
              setImportedIds([localInstallPlan.rootId]);
              setLocalInstallPlan(undefined);
            })
          }
        />
      )}
      {installPromptItem && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) dismissInstallPrompt();
          }}
          title={
            i18n.language.startsWith("zh") ? "插件安装完成" : "Plugin installed"
          }
          description={
            i18n.language.startsWith("zh")
              ? `是否立即开启“${installPromptItem.manifest.name}”？${scope === "global" || installPromptItem.manifest.activationScope === "global" ? "将在所有工作区开启。" : sessionId && projectId === "independent" ? "将在当前对话开启。" : "将在当前项目开启。"}`
              : `Enable “${installPromptItem.manifest.name}” now? ${scope === "global" || installPromptItem.manifest.activationScope === "global" ? "This applies to all workspaces." : sessionId && projectId === "independent" ? "This applies to the current conversation." : "This applies to the current project."}`
          }
          footer={
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={dismissInstallPrompt}
              >
                {i18n.language.startsWith("zh") ? "暂不开启" : "Not now"}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  dismissInstallPrompt();
                  change(
                    installPromptItem,
                    scope === "global" ||
                      installPromptItem.manifest.activationScope === "global"
                      ? null
                      : projectId,
                    true,
                  );
                }}
              >
                {i18n.language.startsWith("zh") ? "立即开启" : "Enable now"}
              </Button>
            </>
          }
          children={null}
        />
      )}
      {globalChange && globalChangeItem && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setGlobalChange(null);
          }}
          icon={<Globe2 size={20} />}
          title={t(
            globalChange.enabled
              ? "plugins.enableGlobalConfirm"
              : "plugins.disableGlobalConfirm",
            { name: globalChangeItem.manifest.name },
          )}
          description={t("plugins.globalChangeDescription")}
          children={null}
          footer={
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setGlobalChange(null)}
              >
                {t("plugins.globalChangeCancel")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  const pending = globalChange;
                  setGlobalChange(null);
                  change(globalChangeItem, null, pending.enabled);
                }}
              >
                {t(
                  globalChange.enabled
                    ? "plugins.enableGlobalAction"
                    : "plugins.disableGlobalAction",
                )}
              </Button>
            </>
          }
        />
      )}
      {snapshot.plugins
        .filter((item) => item.manifest.id === uninstallId)
        .map((item) => (
          <PluginUninstallDialog
            key={item.manifest.id}
            item={item}
            busy={busy}
            error={uninstallError}
            onCancel={() => {
              setUninstallId(undefined);
              setUninstallError("");
            }}
            onConfirm={() =>
              void perform(
                async () => {
                  await pluginApi.remove(item.manifest.id);
                  setUninstallId(undefined);
                  setSelected(null);
                },
                (cause) => setUninstallError(String(cause)),
              )
            }
          />
        ))}
      {uninstallId &&
        !snapshot.plugins.some((item) => item.manifest.id === uninstallId) && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) {
                setUninstallId(undefined);
                setUninstallError("");
              }
            }}
            title={
              snapshot.errors.some(
                (item) =>
                  item.id === uninstallId &&
                  item.message.includes("Plugin ID changed"),
              )
                ? i18n.language.startsWith("zh")
                  ? `移除“${uninstallId}”的旧安装记录？`
                  : `Remove the old installation record for “${uninstallId}”?`
                : t("plugins.remove") + ` ${uninstallId}？`
            }
            description={
              snapshot.errors.some(
                (item) =>
                  item.id === uninstallId &&
                  item.message.includes("Plugin ID changed"),
              )
                ? i18n.language.startsWith("zh")
                  ? "移除旧 ID 的注册和配置。原目录中的插件文件与存储数据会保留。"
                  : "Remove the old ID and its settings. Files in the original directory and stored data are kept."
                : t("plugins.removeConfirm")
            }
            footer={
              <>
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => {
                    setUninstallId(undefined);
                    setUninstallError("");
                  }}
                >
                  {i18n.language.startsWith("zh") ? "取消" : "Cancel"}
                </Button>
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      async () => {
                        await pluginApi.remove(uninstallId);
                        setUninstallId(undefined);
                      },
                      (cause) => setUninstallError(String(cause)),
                    )
                  }
                >
                  {busy
                    ? i18n.language.startsWith("zh")
                      ? "正在移除…"
                      : "Removing…"
                    : t("plugins.remove")}
                </Button>
              </>
            }
          >
            {uninstallError && (
              <DialogNotice tone="error">
                {i18n.language.startsWith("zh")
                  ? "移除失败，请重试。若仍失败，请重启应用。"
                  : "Removal failed. Try again; restart the app if it keeps failing."}
                <details>
                  <summary>{t("plugins.errorDetails")}</summary>
                  <code>{uninstallError}</code>
                </details>
              </DialogNotice>
            )}
          </Dialog>
        )}
      {reimportId && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setReimportId(undefined);
              setReimportError("");
            }
          }}
          title={
            i18n.language.startsWith("zh")
              ? "按新 ID 重新导入插件？"
              : "Import plugin under its new ID?"
          }
          description={
            i18n.language.startsWith("zh")
              ? `将从原目录读取当前清单，替换“${reimportId}”的安装记录。旧 ID 的配置和权限不会转给新 ID。`
              : `Read the current manifest from the original directory and replace the installation record for “${reimportId}”. Settings and permissions for the old ID will not transfer.`
          }
          footer={
            <>
              <Button
                variant="quiet"
                disabled={busy}
                onClick={() => {
                  setReimportId(undefined);
                  setReimportError("");
                }}
              >
                {i18n.language.startsWith("zh") ? "取消" : "Cancel"}
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() =>
                  void perform(
                    async () => {
                      await pluginApi.reimportChangedId(reimportId);
                      setReimportId(undefined);
                    },
                    (cause) => setReimportError(String(cause)),
                  )
                }
              >
                {busy
                  ? i18n.language.startsWith("zh")
                    ? "正在导入…"
                    : "Importing…"
                  : i18n.language.startsWith("zh")
                    ? "重新导入"
                    : "Import"}
              </Button>
            </>
          }
        >
          {reimportError && (
            <DialogNotice tone="error">
              {i18n.language.startsWith("zh")
                ? "重新导入失败，请检查插件目录。"
                : "Import failed. Check the plugin directory."}
              <details>
                <summary>{t("plugins.errorDetails")}</summary>
                <code>{reimportError}</code>
              </details>
            </DialogNotice>
          )}
        </Dialog>
      )}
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
              await pluginApi.setEnabled(
                pending.manifest.id,
                pending.projectId,
                pending.enabled,
                pending.token,
                sessionId,
              );
            })
          }
        />
      )}
      <div className="extension-scope">
        <span>
          {i18n.language.startsWith("zh") ? "管理范围" : "Manage scope"}
        </span>
        <Select
          label={t("extensions.scope")}
          value={scope}
          width="compact"
          options={[
            ...(projectId === "independent" && !sessionId
              ? []
              : [
                  {
                    value: "project",
                    label:
                      projectId === "independent"
                        ? t("plugins.conversation", {
                            defaultValue: "Current conversation",
                          })
                        : t("plugins.project"),
                  },
                ]),
            {
              value: "global",
              label: i18n.language.startsWith("zh")
                ? "所有工作区"
                : "All workspaces",
            },
          ]}
          onValueChange={(value) => setScope(value as typeof scope)}
        />
        <span>
          {scope === "global"
            ? i18n.language.startsWith("zh")
              ? "单独设置过的工作区不受影响"
              : "Workspace overrides are preserved"
            : i18n.language.startsWith("zh")
              ? "未单独设置的插件沿用全局设置"
              : "Plugins without overrides use global settings"}
        </span>
      </div>
      {detail ? (
        <PluginDetail
          projectId={projectId}
          installed={snapshot.plugins}
          sessionId={sessionId}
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
              pluginMarketApi.rollback(detail.manifest.id, digest),
            );
          }}
          onReplaceRevision={(id) => {
            void perform(() => pluginRevisionApi.replace(id));
          }}
        />
      ) : selected?.kind === "mcp" ? (
        <McpDetail
          scope={configurationScope}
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
          <CollectionToolbar
            layout="inline"
            className="extension-collection-toolbar"
            filters={
              <Tabs
                variant="quiet"
                value={tab}
                onValueChange={(value) => setTab(value as Tab)}
              >
                <TabsList aria-label={t("extensions.tab.all")}>
                  {(["all", "plugin", "mcp", "skill"] as const).map((value) => (
                    <TabsTrigger
                      key={value}
                      value={value}
                      count={counts[value]}
                    >
                      {t(`extensions.tab.${value}`)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            }
            search={
              <Input
                label={t("extensions.search")}
                hideLabel
                leftIcon={<Search size={14} />}
                placeholder={
                  i18n.language.startsWith("zh")
                    ? "搜索已安装的扩展"
                    : "Search installed extensions"
                }
                value={query}
                onChange={setQuery}
              />
            }
          />
          <PluginConfigurationNotice
            diagnostics={snapshot.configurationDiagnostics}
          />
          {snapshot.errors.map((item) => (
            <div className="extension-load-error" key={item.id}>
              <div className="extension-error-content">
                <strong>{item.id}</strong>
                <span className="extension-error-badge">
                  {t("plugins.loadFailed", { defaultValue: "加载失败" })}
                </span>
                <p>
                  {item.message.includes("Plugin ID changed")
                    ? i18n.language.startsWith("zh")
                      ? "插件源文件中的 ID 已改变，旧注册无法加载。可以移除旧注册后重新导入该插件。"
                      : "The plugin source now has a different ID. Remove the old registration, then import the plugin again."
                    : item.message.includes("Plugin manifest changed")
                      ? t("plugins.manifestChanged", {
                          defaultValue:
                            "插件配置已更新，请移除后重新导入，再确认新的权限。",
                        })
                      : item.message.includes("configured but not installed")
                        ? i18n.language.startsWith("zh")
                          ? "配置引用的插件尚未安装，请从插件市场安装；原有配置会保留。"
                          : "A configured plugin is not installed. Install it from the market; existing settings are retained."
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
              {!item.id.startsWith("composition:") && (
                <div className="extension-error-actions">
                  {item.message.includes("Plugin ID changed") && (
                    <Button
                      variant="primary"
                      size="small"
                      disabled={busy}
                      onClick={() => {
                        setReimportError("");
                        setReimportId(item.id);
                      }}
                    >
                      {i18n.language.startsWith("zh")
                        ? "按新 ID 重新导入"
                        : "Import with new ID"}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="small"
                    disabled={busy}
                    onClick={() => remove(item.id)}
                  >
                    {item.message.includes("Plugin ID changed")
                      ? i18n.language.startsWith("zh")
                        ? "移除旧安装记录"
                        : "Remove old record"
                      : t("plugins.remove")}
                  </Button>
                </div>
              )}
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
                item.enabled
                  ? window.pal.mcp.disconnect(item.id, configurationScope)
                  : window.pal.mcp.connect(item.id, configurationScope),
              )
            }
          />
          {!plugins.length && !servers.length && (
            <DialogNotice>{t("extensions.empty")}</DialogNotice>
          )}
          {(tab === "mcp" || servers.length > 0) && (
            <p className="extension-footnote">{t("extensions.mcpScope")}</p>
          )}
        </>
      )}
    </SettingsPage>
  );
}
