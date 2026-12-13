import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { createPortal } from "react-dom";
import { readPluginCatalog } from "./catalog";
import { useState } from "react";
import { ChevronDown, Search } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@yomni/ui/primitives";
import { CollectionToolbar } from "@yomni/ui/collection";
import { Menu } from "@yomni/ui/menu";

import { DialogNotice, Dialog } from "@yomni/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@yomni/ui/tabs";
import { UiProvider } from "@yomni/ui/provider";
import { PluginConfigurationNotice } from "./PluginConfigurationNotice";
import { usePluginSettings } from "./usePluginSettings";
import { ExtensionList } from "./ExtensionList";
import { PluginDetail } from "./PluginDetail";
import type { PluginManifest, PluginInstallPlan } from "@yomni/contracts";
import { PluginInstallDialog } from "./PluginInstallDialog";
import {
  PluginPackagePreparationDialog,
  usePluginPackagePreparation,
} from "./PluginPackagePreparation";
import { PluginTrustDialog } from "./PluginTrustDialog";
import {
  bundleMembers,
  bundleEnabled,
  pluginCatalogEntries,
} from "./plugin-bundles";
import "./plugins.css";
import "./market-cover.css";
import "./plugin-market.css";
import { PluginMarketPage } from "./PluginMarketPage";
import { PluginUninstallDialog } from "./PluginUninstallDialog";
import { PluginDataRemovalOption } from "./PluginDataRemovalOption";
import { PluginOperationNotice } from "./PluginOperationNotice";
import { SettingsHeading, SettingsPage } from "@yomni/ui/settings";
import { newlyInstalledPlugins } from "./plugin-install-result";
import { usePluginActions } from "./plugin-api";
import { SkillMarketPage } from "./SkillMarketPage";
import { SkillCatalog } from "./SkillCatalog";
import { useSkillLibrary } from "./useSkillLibrary";

type Tab = "plugin" | "skill";
export function PluginSettingsPage({
  projectId = "",
  sessionId,
  initialPluginId,
}: {
  projectId?: string;
  sessionId?: string | undefined;
  initialPluginId?: string | undefined;
}): React.JSX.Element {
  const [page, setPage] = useState<"installed" | "discover" | "updates">(
    "installed",
  );
  const { i18n } = useTranslation();
  const [manageId, setManageId] = useState<string | undefined>(initialPluginId);
  const [installedIds, setInstalledIds] = useState<string[]>([]);
  const [discoverKind, setDiscoverKind] = useState<Tab>("plugin");
  const [installedKind, setInstalledKind] = useState<Tab>("plugin");
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const zh = i18n.language.startsWith("zh");
  const discoverFilter = (
    <Tabs
      variant="quiet"
      value={discoverKind}
      onValueChange={(value) => setDiscoverKind(value as Tab)}
    >
      <TabsList aria-label={zh ? "扩展类型" : "Extension type"}>
        <TabsTrigger value="plugin">{zh ? "插件" : "Plugins"}</TabsTrigger>
        <TabsTrigger value="skill">{zh ? "技能" : "Skills"}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
  return (
    <UiProvider
      density="compact"
      locale={zh ? "zh-CN" : "en"}
      className="plugin-settings-view yomni-settings-codex"
    >
      <div className="plugin-settings-header">
        <SettingsHeading
          title={zh ? "插件" : "Plugins"}
          actions={
            <div className="plugin-workbench-actions" ref={setActionsHost} />
          }
        />
        {
          <Tabs
            variant="underline"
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
        }
      </div>
      {page === "installed" ? (
        <InstalledPluginsPage
          projectId={projectId}
          sessionId={sessionId}
          initialId={manageId}
          actionsHost={actionsHost}
          installedIds={installedIds}
          onInstallPromptDone={() => setInstalledIds([])}
          initialTab={installedKind}
        />
      ) : page === "discover" && discoverKind === "skill" ? (
        <SkillMarketPage
          filters={discoverFilter}
          actionsHost={actionsHost}
          onManage={() => {
            setInstalledKind("skill");
            setPage("installed");
          }}
        />
      ) : (
        <PluginMarketPage
          key={page}
          actionsHost={actionsHost}
          projectId={projectId}
          updates={page === "updates"}
          extensionFilter={page === "discover" ? discoverFilter : undefined}
          onInstalled={(id, prompt = false) => {
            setInstalledIds(prompt && id ? [id] : []);
            setManageId(id);
            setInstalledKind("plugin");
            setPage("installed");
          }}
        />
      )}
    </UiProvider>
  );
}
function InstalledPluginsPage({
  projectId,
  sessionId,
  initialId,
  installedIds,
  onInstallPromptDone,
  initialTab,
  actionsHost,
}: {
  projectId: string;
  sessionId?: string | undefined;
  initialId?: string | undefined;
  actionsHost: HTMLDivElement | null;
  installedIds: string[];
  onInstallPromptDone(): void;
  initialTab: Tab;
}): React.JSX.Element {
  const platform = useApplicationPlatform();
  const { pluginApi, pluginMarketApi, pluginRevisionApi } = usePluginActions();
  const { t, i18n } = useTranslation("core");
  const { snapshot, busy, pendingPluginIds, errorCause, clearError, perform } =
    usePluginSettings(projectId, sessionId);
  const configurationScope = { projectId: null };
  const [tab, setTab] = useState<Tab>(initialTab);
  const skillLibrary = useSkillLibrary();
  const [skillSelected, setSkillSelected] = useState<string>();
  const [query, setQuery] = useState("");
  const [uninstallTarget, setUninstallTarget] = useState<{
    id: string;
    kind: "plugin" | "failed";
  }>();
  const uninstallId = uninstallTarget?.id;
  const [clearUninstallData, setClearUninstallData] = useState(false);
  const failedInstallation = uninstallTarget?.kind === "failed";
  const bundledFallback =
    failedInstallation &&
    snapshot.plugins.some(
      (item) => item.manifest.id === uninstallId && item.origin === "bundled",
    );
  const [localInstallPlan, setLocalInstallPlan] = useState<PluginInstallPlan>();
  const packagePreparation = usePluginPackagePreparation();
  const [uninstallError, setUninstallError] = useState("");
  const [reimportId, setReimportId] = useState<string>();
  const [reimportError, setReimportError] = useState("");
  const [importedIds, setImportedIds] = useState<string[]>([]);
  const [trust, setTrust] = useState<{
    token: string;
    manifest: PluginManifest;
    members?: readonly PluginManifest[];
    enabled: boolean;
  } | null>(null);
  const change = (item: (typeof snapshot.plugins)[number], next: boolean) =>
    void perform(
      async () => {
        if (
          next &&
          item.manifest.kind !== "skill" &&
          (!item.granted || item.manifest.bundle)
        ) {
          const confirmation = await pluginApi.prepareEnable(
            item.manifest.id,
            next,
          );
          if (confirmation.reviewRequired === false)
            await pluginApi.setEnabled(
              item.manifest.id,
              next,
              confirmation.token,
            );
          else setTrust({ ...confirmation, enabled: next });
        } else await pluginApi.setEnabled(item.manifest.id, next, undefined);
      },
      undefined,
      item.manifest.id,
    );
  const [selected, setSelected] = useState<{
    kind: "plugin";
    id: string;
  } | null>(initialId ? { kind: "plugin", id: initialId } : null);
  const [bundleParent, setBundleParent] = useState<string>();
  const enabled = (item: (typeof snapshot.plugins)[number]) =>
    bundleEnabled(item, snapshot.plugins);
  const toggle = (item: (typeof snapshot.plugins)[number]) =>
    change(item, !enabled(item));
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
          () => readPluginCatalog(platform, null),
        ),
      );
    });
  const remove = (id: string, kind: "plugin" | "failed" = "plugin") => {
    setClearUninstallData(false);
    setUninstallError("");
    setUninstallTarget({ id, kind });
  };
  const detail =
    selected?.kind === "plugin"
      ? snapshot.plugins.find((item) => item.manifest.id === selected.id)
      : undefined;
  const catalogEntries = pluginCatalogEntries(snapshot.plugins);
  const catalogIds = new Set(catalogEntries.map((item) => item.manifest.id));
  const counts = {
    plugin: catalogEntries.length,
    skill: skillLibrary.skills.length,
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
      (tab === "plugin"
        ? catalogIds.has(item.manifest.id)
        : item.manifest.kind === "skill") &&
      (matches(
        item.manifest.id,
        item.manifest.name,
        item.manifest.description,
      ) ||
        bundleMembers(item, snapshot.plugins).some((member) =>
          matches(
            member.manifest.id,
            member.manifest.name,
            member.manifest.description,
          ),
        )),
  );
  return (
    <SettingsPage
      className="extension-manager"
      title={i18n.language.startsWith("zh") ? "已安装" : "Installed"}
    >
      {actionsHost &&
        !detail &&
        !selected &&
        !skillSelected &&
        createPortal(
          <Menu
            className="extension-add-menu-trigger"
            label={t("extensions.add")}
            triggerContent={
              <>
                {t("extensions.add")}
                <ChevronDown size={14} />
              </>
            }
            popupAlign="end"
            items={[
              {
                label: t("plugins.installPackage", {
                  defaultValue: i18n.language.startsWith("zh")
                    ? "安装插件包…"
                    : "Install plugin package…",
                }),
                onSelect: () => importPlugin(packagePreparation.importPackage),
              },
              {
                label: t("plugins.import"),
                onSelect: () => importPlugin(() => pluginApi.importDirectory()),
              },
              {
                label: t("extensions.importSkill"),
                onSelect: () =>
                  void perform(() =>
                    (async () => {
                      await pluginApi.importSkill(
                        undefined,
                        configurationScope,
                      );
                      await skillLibrary.refresh();
                      setTab("skill");
                    })(),
                  ),
              },
            ]}
          />,
          actionsHost,
        )}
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
              ? `是否立即开启“${installPromptItem.manifest.name}”？`
              : `Enable “${installPromptItem.manifest.name}” now?`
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
                  change(installPromptItem, true);
                }}
              >
                {i18n.language.startsWith("zh") ? "立即开启" : "Enable now"}
              </Button>
            </>
          }
          children={null}
        />
      )}
      {snapshot.plugins
        .filter(
          (item) => !failedInstallation && item.manifest.id === uninstallId,
        )
        .map((item) => (
          <PluginUninstallDialog
            key={item.manifest.id}
            item={item}
            busy={busy}
            error={uninstallError}
            onCancel={() => {
              setUninstallTarget(undefined);
              setUninstallError("");
            }}
            onConfirm={(clearData) =>
              void perform(
                async () => {
                  await pluginApi.remove(item.manifest.id, clearData);
                  setUninstallTarget(undefined);
                  setSelected(null);
                },
                (cause) => setUninstallError(String(cause)),
              )
            }
          />
        ))}
      {uninstallId &&
        (failedInstallation ||
          !snapshot.plugins.some(
            (item) => item.manifest.id === uninstallId,
          )) && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !busy) {
                setUninstallTarget(undefined);
                setUninstallError("");
              }
            }}
            title={
              failedInstallation
                ? i18n.language.startsWith("zh")
                  ? "移除失败的安装记录？"
                  : "Remove failed installation?"
                : snapshot.errors.some(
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
              failedInstallation
                ? bundledFallback
                  ? i18n.language.startsWith("zh")
                    ? "只移除失败的外部安装记录。程序自带版本及其当前运行状态不变。"
                    : "Only the failed external installation record is removed. The bundled version keeps its current state."
                  : i18n.language.startsWith("zh")
                    ? "从此应用中移除失败的安装记录。"
                    : "Remove the failed installation record from this app."
                : snapshot.errors.some(
                      (item) =>
                        item.id === uninstallId &&
                        item.message.includes("Plugin ID changed"),
                    )
                  ? i18n.language.startsWith("zh")
                    ? "移除旧 ID 的安装记录，原目录中的插件文件保留。"
                    : "Remove the old installation record. Files in the original directory are kept."
                  : t("plugins.removeConfirm")
            }
            footer={
              <>
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => {
                    setUninstallTarget(undefined);
                    setUninstallError("");
                  }}
                >
                  {i18n.language.startsWith("zh") ? "取消" : "Cancel"}
                </Button>
                <Button
                  data-tone="danger"
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(
                      async () => {
                        await pluginApi.remove(uninstallId, clearUninstallData);
                        setUninstallTarget(undefined);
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
            <PluginDataRemovalOption
              checked={clearUninstallData}
              onChange={setClearUninstallData}
              busy={busy}
              sharedActive={
                !!bundledFallback &&
                snapshot.plugins.some(
                  (item) =>
                    item.manifest.id === uninstallId && item.effectiveEnabled,
                )
              }
            />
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
          members={trust.members}
          busy={busy || pendingPluginIds.has(trust.manifest.id)}
          onCancel={() => setTrust(null)}
          onConfirm={() =>
            void perform(
              async () => {
                const pending = trust;
                setTrust(null);
                await pluginApi.setEnabled(
                  pending.manifest.id,
                  pending.enabled,
                  pending.token,
                );
              },
              undefined,
              trust.manifest.id,
            )
          }
        />
      )}
      {detail ? (
        <PluginDetail
          projectId={projectId}
          installed={snapshot.plugins}
          sessionId={sessionId}
          item={detail}
          onSelectMember={(item) => {
            setBundleParent(detail.manifest.id);
            setSelected(item);
          }}
          onToggleMember={toggle}
          enabled={enabled(detail)}
          busy={busy || pendingPluginIds.has(detail.manifest.id)}
          onBack={() => {
            setSelected(
              bundleParent ? { kind: "plugin", id: bundleParent } : null,
            );
            setBundleParent(undefined);
          }}
          onToggle={() => toggle(detail)}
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
      ) : (
        <>
          {!skillSelected && (
            <CollectionToolbar
              layout="inline"
              className="extension-collection-toolbar"
              filters={
                <Tabs
                  variant="quiet"
                  value={tab}
                  onValueChange={(value) => {
                    setTab(value as Tab);
                    setSkillSelected(undefined);
                  }}
                >
                  <TabsList aria-label={t("plugins.title")}>
                    {(["plugin", "skill"] as const).map((value) => (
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
          )}
          {tab === "skill" ? (
            <SkillCatalog
              library={skillLibrary}
              query={query}
              selected={skillSelected}
              onSelect={setSkillSelected}
            />
          ) : (
            <>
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
                          : item.message.includes(
                                "configured but not installed",
                              )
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
                        {t("plugins.errorDetails", {
                          defaultValue: "技术详情",
                        })}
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
                        onClick={() => remove(item.id, "failed")}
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
                catalog={snapshot.plugins}
                busy={busy}
                pendingPluginIds={pendingPluginIds}
                enabled={enabled}
                onSelect={setSelected}
                onTogglePlugin={toggle}
              />
              {!plugins.length && (
                <DialogNotice>{t("extensions.empty")}</DialogNotice>
              )}
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}
