import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";

import { readPluginCatalog } from "./catalog";
import { PluginInformation, PluginInspection } from "./PluginPresentation";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { Download, RefreshCw, Check, Trash2 } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginMarketSnapshot,
  type PluginMarketEntry,
  type PluginManifest,
  type PluginStatus,
  type PluginPackageRecord,
  type PluginInstallPlan,
} from "@yomni/contracts";
import { usePluginSettings } from "./usePluginSettings";
import { usePluginActions } from "./plugin-api";
import { PluginInstallDialog } from "./PluginInstallDialog";
import {
  PluginPackagePreparationDialog,
  usePluginPackagePreparation,
} from "./PluginPackagePreparation";
import { newlyInstalledPlugins } from "./plugin-install-result";
import { PluginUninstallDialog } from "./PluginUninstallDialog";
import { PluginOperationNotice } from "./PluginOperationNotice";
import { MarketCatalog } from "./MarketCatalog";
import { Button, Input, Switch } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Form, FormItem, SettingsPage } from "@yomni/ui/settings";
import { Tooltip } from "@yomni/ui/tooltip";

const sizeLabel = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const version = (a: string, b: string) => {
  const aa = a.split(".").map(Number),
    bb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++)
    if (aa[i] !== bb[i]) return (aa[i] ?? 0) - (bb[i] ?? 0);
  return 0;
};
export function PluginMarketPage({
  projectId,
  updates,
  onInstalled,
  extensionFilter,
  actionsHost,
}: {
  actionsHost: HTMLDivElement | null;
  projectId: string;
  updates: boolean;
  onInstalled: (id?: string, prompt?: boolean) => void;
  extensionFilter?: React.ReactNode;
}) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const { pluginMarketApi, pluginApi } = usePluginActions();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {
    snapshot: installed,
    busy,
    errorCause,
    clearError,
    perform,
  } = usePluginSettings(projectId);
  const [catalog, setCatalog] = useState<PluginMarketSnapshot>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [repository, setRepository] = useState("");
  const [addingRepository, setAddingRepository] = useState(false);
  const [selected, setSelected] = useState<PluginMarketEntry>();
  const [uninstallId, setUninstallId] = useState<string>();
  const [installPlan, setInstallPlan] = useState<PluginInstallPlan>();
  const packagePreparation = usePluginPackagePreparation();
  const [installingId, setInstallingId] = useState<string>();
  useEffect(() => {
    let disposed = false;
    const timer = setInterval(() => {
      void services.plugins
        .installationProgress()
        .then((installations) => {
          if (!disposed)
            setCatalog((current) => {
              if (
                !current ||
                (!current.installations?.length && !installations.length)
              )
                return current;
              return { ...current, installations };
            });
        })
        .catch(() => {});
    }, 500);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, []);
  const progressFor = (id: string) =>
    catalog?.installations?.find((item) => item.id === id);
  const activeInstall = catalog?.installations?.some(
    (item) => !["completed", "failed"].includes(item.phase),
  );
  const renderProgress = (id: string) => {
    const progress = progressFor(id);
    if (!progress || progress.phase === "completed") return null;
    const labels = {
      queued: zh ? "等待下载" : "Queued",
      downloading: zh ? "下载中" : "Downloading",
      verifying: zh ? "校验中" : "Verifying",
      installing: zh ? "安装中" : "Installing",
      completed: zh ? "安装完成" : "Installed",
      failed: zh ? "安装失败，可重试" : "Failed; retry",
    };
    return (
      <div className="market-install-progress" role="status">
        <span>
          {labels[progress.phase]}
          {progress.phase === "downloading" && progress.total > 0
            ? ` · ${sizeLabel(progress.received)} / ${sizeLabel(progress.total)}`
            : ""}
        </span>
        {!["completed", "failed"].includes(progress.phase) && (
          <progress
            max={progress.total || undefined}
            value={
              progress.phase === "downloading" && progress.total > 0
                ? progress.received
                : undefined
            }
            aria-label={labels[progress.phase]}
          />
        )}
      </div>
    );
  };
  const [history, setHistory] = useState<PluginPackageRecord[]>([]);
  const refresh = async (remote: boolean) => {
    setLoading(true);
    setFailure("");
    setNotice("");
    try {
      const result = await services.plugins.marketSnapshot({
        refresh: remote,
      });
      setCatalog(result);
    } catch (cause) {
      setFailure(String(cause));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void refresh(true);
  }, []);
  useEffect(() => {
    setHistory([]);
    if (!selected) return;
    let disposed = false;
    void pluginMarketApi
      .versions(selected.manifest.id)
      .then((versions) => {
        if (!disposed) setHistory(versions);
      })
      .catch((cause) => {
        if (!disposed) setFailure(String(cause));
      });
    return () => {
      disposed = true;
    };
  }, [selected]);
  const compatible = (entry: PluginMarketEntry) =>
    !!catalog &&
    !entry.compatibilityIssues?.length &&
    version(catalog.hostVersion, entry.minHostVersion) >= 0 &&
    (entry.platforms.includes("any") ||
      entry.platforms.includes(catalog.platform));
  const find = (id: string) =>
    installed.plugins.find((item) => item.manifest.id === id);
  const pendingUpdates = catalog?.pendingUpdates ?? [];
  const pendingFor = (id: string) =>
    pendingUpdates.find((item) => item.id === id);
  const entries = updates
    ? (catalog?.entries ?? []).filter(({ manifest }) => {
        const item = find(manifest.id);
        const pending = pendingFor(manifest.id);
        return (
          item &&
          (item.package || item.origin === "bundled") &&
          version(manifest.version, item.manifest.version) > 0 &&
          (!pending || version(manifest.version, pending.version) > 0)
        );
      })
    : (catalog?.entries ?? []);
  const install = (entry: PluginMarketEntry) => {
    if (busy || installingId || activeInstall) return;
    setInstallingId(entry.manifest.id);
    void perform(async () => {
      setNotice("");
      const plan = await pluginMarketApi.planInstall(
        entry.manifest.id,
        entry.sha256,
      );
      setSelected(undefined);
      setInstallPlan(plan);
    }).finally(() => setInstallingId(undefined));
  };
  const confirmInstall = () => {
    if (!installPlan || busy || installingId) return;
    const plan = installPlan;
    const entry = plan.items.find(
      (item) => item.manifest.id === plan.rootId,
    )!.entry!;
    setInstallPlan(undefined);
    setInstallingId(plan.rootId);
    void perform(async () => {
      await pluginMarketApi.confirmInstall(plan.token);
      setInstallPlan(undefined);
      const next = await services.plugins.marketSnapshot();
      setCatalog(next);
      if (!find(entry.manifest.id)) {
        onInstalled(entry.manifest.id, true);
      } else {
        setNotice(zh ? "插件已更新。" : "Plugin updated.");
      }
    }).finally(() => {
      setInstallingId(undefined);
      setInstallPlan(undefined);
    });
  };
  const action = (entry: PluginMarketEntry, compact = false) => {
    const item = find(entry.manifest.id);
    const pending = pendingFor(entry.manifest.id);
    const awaitingRestart =
      !!pending && version(pending.version, entry.manifest.version) >= 0;
    const newer =
      item && version(entry.manifest.version, item.manifest.version) > 0;
    const disabled =
      loading ||
      !!activeInstall ||
      !!installingId ||
      awaitingRestart ||
      !compatible(entry) ||
      (!!item && ((!item.package && item.origin !== "bundled") || !newer));
    if (item)
      return (
        <div className="market-entry-actions">
          {newer && (item.package || item.origin === "bundled") && (
            <Button
              variant={compact ? "outline" : "primary"}
              loading={installingId === entry.manifest.id}
              disabled={disabled}
              onClick={() => install(entry)}
            >
              {!compact && <Download size={14} />}
              {awaitingRestart
                ? zh
                  ? "待重启生效"
                  : "Restart to apply"
                : zh
                  ? "更新"
                  : "Update"}
            </Button>
          )}
          {(!compact ||
            !newer ||
            (!item.package && item.origin !== "bundled")) && (
            <Button
              variant="quiet"
              onClick={() => onInstalled(item.manifest.id)}
            >
              {compact && <Check size={14} />}
              {zh ? "管理" : "Manage"}
            </Button>
          )}
          {!compact && (item.removable ?? item.origin === "installed") && (
            <Button
              data-tone="danger"
              variant="quiet"
              className="market-uninstall"
              disabled={busy || loading}
              aria-label={
                zh
                  ? `卸载 ${item.manifest.name}`
                  : `Uninstall ${item.manifest.name}`
              }
              onClick={() => {
                setSelected(undefined);
                setUninstallId(item.manifest.id);
              }}
            >
              <Trash2 size={14} />
              {zh ? "卸载" : "Uninstall"}
            </Button>
          )}
        </div>
      );
    return (
      <Button
        variant={compact ? "outline" : "primary"}
        loading={installingId === entry.manifest.id}
        disabled={disabled}
        onClick={() => install(entry)}
      >
        {!compact && <Download size={14} />}
        {!compatible(entry)
          ? zh
            ? "版本不兼容"
            : "Incompatible"
          : zh
            ? "安装"
            : "Install"}
      </Button>
    );
  };
  const selectedManifest =
    selected && localizeMetadata(selected.manifest, i18n.language);
  return (
    <SettingsPage
      className={
        updates
          ? "plugin-market plugin-market-updates"
          : "plugin-market plugin-market-discover"
      }
      title={
        updates
          ? zh
            ? "插件更新"
            : "Plugin updates"
          : zh
            ? "插件市场"
            : "Plugin market"
      }
    >
      {actionsHost &&
        createPortal(
          <div className="market-global-actions">
            {!updates && (
              <Button
                variant="outline"
                onClick={() => setAddingRepository(true)}
              >
                <Download size={14} />
                {zh ? "从其他来源安装" : "Install from another source"}
              </Button>
            )}
            {updates ? (
              <Button
                variant="outline"
                disabled={busy || loading}
                onClick={() => {
                  if (!catalog?.source.autoUpdate) return void refresh(true);
                  void perform(async () => {
                    await pluginMarketApi.checkUpdates();
                    await refresh(false);
                  });
                }}
              >
                <RefreshCw size={14} />
                {zh ? "检查更新" : "Check for updates"}
              </Button>
            ) : (
              <Tooltip content={zh ? "刷新目录" : "Refresh catalog"}>
                <Button
                  variant="quiet"
                  size="icon"
                  aria-label={zh ? "刷新目录" : "Refresh catalog"}
                  disabled={loading || busy}
                  aria-busy={loading || undefined}
                  onClick={() => void refresh(true)}
                >
                  <RefreshCw size={14} />
                </Button>
              </Tooltip>
            )}
          </div>,
          actionsHost,
        )}
      <PluginOperationNotice
        cause={errorCause ?? (failure || null)}
        locale={i18n.language}
        onClose={() => {
          clearError();
          setFailure("");
        }}
        onViewInstalled={() => onInstalled()}
      />
      {packagePreparation.pending && (
        <PluginPackagePreparationDialog
          progress={packagePreparation.progress}
          cancel={packagePreparation.cancel}
          zh={zh}
        />
      )}
      {installPlan && (
        <PluginInstallDialog
          installed={installed.plugins}
          plan={installPlan}
          busy={busy || !!installingId}
          error=""
          onCancel={() => {
            void pluginMarketApi
              .discardInstallPlan(installPlan.token)
              .catch(() => {});
            setInstallPlan(undefined);
          }}
          onConfirm={confirmInstall}
        />
      )}
      {installed.plugins
        .filter((item) => item.manifest.id === uninstallId)
        .map((item) => (
          <PluginUninstallDialog
            key={item.manifest.id}
            item={item}
            busy={busy}
            error=""
            onCancel={() => setUninstallId(undefined)}
            onConfirm={(clearData) =>
              void perform(async () => {
                await pluginApi.remove(item.manifest.id, clearData);
                setUninstallId(undefined);
                setNotice(zh ? "插件已卸载。" : "Plugin uninstalled.");
              })
            }
          />
        ))}
      {catalog?.error && (
        <DialogNotice tone="error">
          {zh
            ? "部分插件仓库暂时无法访问，请刷新目录重试。已有插件仍可使用。"
            : "Some plugin sources are unavailable. Refresh to retry. Installed plugins remain available."}
        </DialogNotice>
      )}
      {notice && (
        <DialogNotice>
          {notice}{" "}
          <Button variant="quiet" size="small" onClick={() => onInstalled()}>
            {zh ? "管理已安装" : "Manage installed"}
          </Button>
        </DialogNotice>
      )}
      <Dialog
        open={addingRepository}
        onOpenChange={setAddingRepository}
        title={zh ? "从其他来源安装" : "Install from another source"}
        description={
          zh
            ? "添加 GitHub 仓库或 npm 包，也可以导入本地插件包。"
            : "Add a GitHub repository or npm package, or import a local plugin package."
        }
        footer={
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setAddingRepository(false);
              void perform(async () => {
                const ids = await newlyInstalledPlugins(
                  async () => {
                    const plan = await packagePreparation.importPackage();
                    if (plan) setInstallPlan(plan);
                  },
                  () => readPluginCatalog(platform, null),
                );
                await refresh(false);
                if (ids[0]) onInstalled(ids[0], true);
              });
            }}
          >
            {zh ? "导入本地插件包" : "Import local package"}
          </Button>
        }
      >
        <Form>
          <FormItem label={zh ? "插件来源" : "Plugin source"}>
            <div className="market-repository-row">
              <Input
                label={
                  zh
                    ? "GitHub 仓库或 npm 包"
                    : "GitHub repository or npm package"
                }
                hideLabel
                value={repository}
                onChange={setRepository}
                placeholder="https://github.com/publisher/plugin"
              />
              <Button
                disabled={busy || loading || !repository.trim()}
                onClick={() =>
                  void perform(async () => {
                    await pluginMarketApi.addPackage(repository);
                    setRepository("");
                    await refresh(false);
                    setAddingRepository(false);
                  })
                }
              >
                {zh ? "添加到市场" : "Add to market"}
              </Button>
            </div>
          </FormItem>
        </Form>
      </Dialog>
      <MarketCatalog
        entries={entries}
        installed={installed.plugins}
        updates={updates}
        pendingCount={pendingUpdates.length}
        loading={loading}
        aboveResults={
          !!catalog?.pendingUpdates?.length && (
            <section
              className="market-pending"
              aria-label={zh ? "待生效更新" : "Pending updates"}
            >
              <div className="market-pending-heading">
                <div className="market-pending-copy" role="status">
                  <Check size={18} aria-hidden="true" />
                  <div>
                    <strong>
                      {zh
                        ? `${pendingUpdates.length} 个插件更新已就绪`
                        : `${pendingUpdates.length} plugin updates ready`}
                    </strong>
                    <p>
                      {zh
                        ? "可立即应用，无需重复下载；运行中的插件任务会取消。"
                        : "Ready to apply now without downloading again. Running plugin tasks will be cancelled."}
                    </p>
                  </div>
                </div>
                <div className="market-global-actions">
                  <Button
                    variant="primary"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await pluginMarketApi.applyPendingNow();
                        setCatalog(await services.plugins.marketSnapshot());
                        setNotice(zh ? "插件已更新。" : "Plugins updated.");
                      })
                    }
                  >
                    {zh ? "立即应用" : "Apply now"}
                  </Button>
                  <Button
                    variant="quiet"
                    size="small"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await pluginMarketApi.cancelPending();
                        setCatalog(await services.plugins.marketSnapshot());
                      })
                    }
                  >
                    {zh ? "取消全部" : "Cancel all"}
                  </Button>
                </div>
              </div>
              <details className="market-pending-details">
                <summary>{zh ? "查看更新详情" : "View update details"}</summary>
                <ul>
                  {pendingUpdates.map((item) => {
                    const manifest =
                      catalog.entries.find(
                        (entry) => entry.manifest.id === item.id,
                      )?.manifest ?? find(item.id)?.manifest;
                    return (
                      <li key={item.id}>
                        <span>
                          <strong>
                            {manifest
                              ? localizeMetadata(manifest, i18n.language).name
                              : zh
                                ? "已安装的插件"
                                : "Installed plugin"}
                          </strong>
                        </span>
                        <span className="market-pending-version">
                          v{item.version}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            </section>
          )
        }
        extensionFilter={
          updates ? (
            <div className="market-auto-update">
              <Switch
                label={zh ? "自动更新" : "Auto updates"}
                showLabel
                disabled={!catalog || busy || loading}
                checked={!!catalog?.source.autoUpdate}
                onCheckedChange={(autoUpdate) => {
                  if (!catalog) return;
                  void perform(async () => {
                    await pluginMarketApi.configure({
                      ...catalog.source,
                      autoUpdate,
                    });
                    await refresh(false);
                  });
                }}
              />
            </div>
          ) : (
            extensionFilter
          )
        }
        selected={selected}
        onSelect={setSelected}
        action={action}
        progress={renderProgress}
      >
        {selected && selectedManifest && (
          <>
            {!!selected.compatibilityIssues?.length && (
              <DialogNotice tone="error">
                {selected.compatibilityIssues.join("; ")}
              </DialogNotice>
            )}
            {selected.notes && (
              <section>
                <h3>{zh ? "更新说明" : "Release notes"}</h3>
                <p className="market-notes">{selected.notes}</p>
              </section>
            )}
            <MarketPackageInfo
              key={selectedManifest.id}
              entry={selected}
              manifest={selectedManifest}
              installed={installed.plugins}
            />
            {history.length > 0 && (
              <>
                <h3>{zh ? "本机保留版本" : "Retained versions"}</h3>
                {history.map((item) => (
                  <div className="market-version" key={item.digest}>
                    <span>
                      {item.version} ·{" "}
                      {new Date(item.installedAt).toLocaleDateString()}
                    </span>
                    <Button
                      variant="outline"
                      size="small"
                      disabled={
                        busy ||
                        find(selected.manifest.id)?.package?.digest ===
                          item.digest
                      }
                      onClick={() =>
                        void perform(async () => {
                          await pluginMarketApi.rollback(
                            selected.manifest.id,
                            item.digest,
                          );
                          setSelected(undefined);
                          setNotice(
                            zh
                              ? "版本已恢复，请重新确认权限并启用。代码回退不会还原业务数据。"
                              : "Version restored. Review permissions to enable. Data is not rolled back.",
                          );
                        })
                      }
                    >
                      {zh ? "恢复此版本" : "Restore"}
                    </Button>
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </MarketCatalog>
    </SettingsPage>
  );
}

function MarketPackageInfo({
  entry,
  manifest,
  installed,
}: {
  entry: PluginMarketEntry;
  manifest: PluginManifest;
  installed: readonly PluginStatus[];
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [open, setOpen] = useState(false);
  const source = zh ? "插件市场" : "Marketplace";
  return (
    <details
      className="market-package-info"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {manifest.bundle
          ? zh
            ? "版本与技术声明"
            : "Version and technical declarations"
          : zh
            ? "版本、权限与技术信息"
            : "Version, access and technical details"}
      </summary>
      {open && (
        <>
          <p>
            {zh ? "最低主程序版本" : "Minimum host version"} ·{" "}
            {entry.minHostVersion} · {sizeLabel(entry.bytes)}
          </p>
          {manifest.bundle ? (
            <PluginInformation manifest={manifest} source={source} />
          ) : (
            <PluginInspection
              manifest={manifest}
              source={source}
              installed={installed}
            />
          )}
        </>
      )}
    </details>
  );
}
