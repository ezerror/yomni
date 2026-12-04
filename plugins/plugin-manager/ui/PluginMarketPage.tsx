import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";

import { readPluginCatalog } from "./catalog";
import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useEffect, useState } from "react";
import {
  Download,
  RefreshCw,
  Package,
  Search,
  Check,
  Trash2,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginMarketSnapshot,
  type PluginMarketEntry,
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
import { ExtensionIcon } from "./ExtensionVisuals";
import { Button, Input } from "@yomni/ui/primitives";
import { CatalogCard, CollectionToolbar } from "@yomni/ui/collection";
import { CardGrid } from "@yomni/ui/card";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { Form, FormItem, SettingsPage } from "@yomni/ui/settings";
import { Tooltip } from "@yomni/ui/tooltip";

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
}: {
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
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [repository, setRepository] = useState("");
  const [addingRepository, setAddingRepository] = useState(false);
  const [selected, setSelected] = useState<PluginMarketEntry>();
  const [uninstallId, setUninstallId] = useState<string>();
  const [installPlan, setInstallPlan] = useState<PluginInstallPlan>();
  const packagePreparation = usePluginPackagePreparation();
  const [installingId, setInstallingId] = useState<string>();
  const categoryLabel = (value?: string) => {
    const labels: Record<string, string> = {
      web: "网络",
      knowledge: "知识与记忆",
      development: "开发",
      tasks: "任务管理",
      productivity: "效率",
      appearance: "外观",
      files: "文件",
      search: "搜索",
      testing: "测试",
      interaction: "用户交互",
      media: "媒体",
      personalization: "个性化",
      developer: "开发",
    };
    return value
      ? zh
        ? (labels[value] ?? value)
        : value
      : zh
        ? "扩展"
        : "Extension";
  };
  const sizeLabel = (bytes: number) =>
    bytes < 1024 * 1024
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  useEffect(() => {
    let disposed = false;
    const timer = setInterval(() => {
      void services.plugins
        .installationProgress()
        .then((installations) => {
          if (!disposed)
            setCatalog((current) =>
              current ? { ...current, installations } : current,
            );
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
          {progress.phase === "downloading"
            ? ` · ${sizeLabel(progress.received)} / ${sizeLabel(progress.total)}`
            : ""}
        </span>
        {!["completed", "failed"].includes(progress.phase) && (
          <progress
            max={progress.total || 1}
            value={progress.phase === "queued" ? 0 : progress.received}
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
    if (selected)
      void pluginMarketApi
        .versions(selected.manifest.id)
        .then(setHistory)
        .catch((cause) => setFailure(String(cause)));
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
  const entries = (catalog?.entries ?? []).filter((entry) => {
    const item = find(entry.manifest.id),
      localized = localizeMetadata(entry.manifest, i18n.language);
    return (
      (!updates ||
        (item &&
          (item.package || item.origin === "bundled") &&
          version(entry.manifest.version, item.manifest.version) > 0 &&
          (!pendingFor(entry.manifest.id) ||
            version(
              entry.manifest.version,
              pendingFor(entry.manifest.id)!.version,
            ) > 0))) &&
      (category === "all" || entry.manifest.category === category) &&
      [localized.name, localized.description, entry.manifest.id]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase())
    );
  });
  const install = (entry: PluginMarketEntry) => {
    if (busy || installingId || activeInstall) return;
    setInstallingId(entry.manifest.id);
    void perform(async () => {
      setNotice("");
      setInstallPlan(
        await pluginMarketApi.planInstall(entry.manifest.id, entry.sha256),
      );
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
      setHistory(await pluginMarketApi.versions(entry.manifest.id));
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
        <div className="market-actions">
          {newer && (item.package || item.origin === "bundled") && (
            <Button
              variant="primary"
              loading={installingId === entry.manifest.id}
              disabled={disabled}
              onClick={() => install(entry)}
            >
              <Download size={14} />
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
              title={zh ? "卸载插件" : "Uninstall plugin"}
              onClick={() => setUninstallId(item.manifest.id)}
            >
              <Trash2 size={14} />
              {zh ? "卸载" : "Uninstall"}
            </Button>
          )}
        </div>
      );
    return (
      <Button
        variant="primary"
        loading={installingId === entry.manifest.id}
        disabled={disabled}
        onClick={() => install(entry)}
      >
        <Download size={14} />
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
      className="plugin-market"
      title={
        updates
          ? zh
            ? "插件更新"
            : "Plugin updates"
          : zh
            ? "插件市场"
            : "Plugin market"
      }
      actions={
        !selected ? (
          <div className="market-header-actions">
            {!updates && (
              <Button
                variant="outline"
                onClick={() => setAddingRepository(true)}
              >
                <Download size={14} />
                {zh ? "从其他来源安装" : "Install from another source"}
              </Button>
            )}
            <Tooltip content={zh ? "刷新目录" : "Refresh catalog"}>
              <Button
                variant="quiet"
                size={updates ? "default" : "icon"}
                aria-label={zh ? "刷新目录" : "Refresh catalog"}
                disabled={loading || busy}
                aria-busy={loading || undefined}
                onClick={() => void refresh(true)}
              >
                <RefreshCw size={14} />
                {updates &&
                  (loading
                    ? zh
                      ? "正在获取…"
                      : "Loading…"
                    : zh
                      ? "刷新目录"
                      : "Refresh")}
              </Button>
            </Tooltip>
          </div>
        ) : undefined
      }
    >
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
      {updates && !selected && (
        <div className="market-management">
          {catalog && (
            <div className="market-update-controls market-header-actions">
              <Button
                aria-pressed={!!catalog.source.autoUpdate}
                disabled={busy || loading}
                onClick={() =>
                  void perform(async () => {
                    await pluginMarketApi.configure({
                      ...catalog.source,
                      autoUpdate: !catalog.source.autoUpdate,
                    });
                    await refresh(false);
                  })
                }
              >
                {catalog.source.autoUpdate
                  ? zh
                    ? "自动更新：开启"
                    : "Auto updates: on"
                  : zh
                    ? "自动更新：关闭"
                    : "Auto updates: off"}
              </Button>
              <Button
                disabled={busy || loading}
                onClick={() =>
                  void perform(async () => {
                    await pluginMarketApi.checkUpdates();
                    await refresh(false);
                  })
                }
              >
                {zh ? "检查更新" : "Check updates"}
              </Button>
            </div>
          )}
        </div>
      )}
      {!!catalog?.pendingUpdates?.length && (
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
            <div className="market-header-actions">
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
                  catalog.entries.find((entry) => entry.manifest.id === item.id)
                    ?.manifest ?? find(item.id)?.manifest;
                return (
                  <li key={item.id}>
                    <span>
                      <strong>
                        {manifest
                          ? localizeMetadata(manifest, i18n.language).name
                          : item.id}
                      </strong>
                      <small>{item.id}</small>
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
      )}
      {selected && selectedManifest ? (
        <div className="market-detail extension-detail yomni-extension-detail">
          {!!selected.compatibilityIssues?.length && (
            <DialogNotice tone="error">
              {selected.compatibilityIssues.join("; ")}
            </DialogNotice>
          )}
          <PluginPresentation
            installed={installed.plugins}
            manifest={{
              ...selectedManifest,
              ...(selectedManifest.banner ||
              !find(selected.manifest.id)?.manifest.banner
                ? {}
                : { banner: find(selected.manifest.id)!.manifest.banner! }),
            }}
            onBack={() => setSelected(undefined)}
            backLabel={zh ? "返回目录" : "Back"}
            actions={action(selected)}
          />
          <PluginInformation
            manifest={selectedManifest}
            source={zh ? "插件市场" : "Marketplace"}
          />
          <h3>{zh ? "更新说明" : "Release notes"}</h3>
          <p className="market-notes">
            {selected.notes || (zh ? "暂无说明" : "No release notes")}
          </p>
          <p>
            {zh ? "支持主程序版本" : "Host versions"}：{selected.minHostVersion}{" "}
            ≤ v · {(selected.bytes / 1024 / 1024).toFixed(1)} MB
          </p>
          <h3>{zh ? "请求的权限" : "Requested permissions"}</h3>
          <p>
            {selected.manifest.permissions.join(" · ") ||
              (zh ? "无额外权限" : "No additional permissions")}
          </p>
          {history.length > 0 && (
            <>
              <h3>{zh ? "本机保留版本" : "Retained versions"}</h3>
              {history.map((item) => (
                <div className="market-version" key={item.digest}>
                  <span>
                    {item.version} ·{" "}
                    {new Date(item.installedAt).toLocaleDateString()}
                  </span>
                  <button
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
                        setNotice(
                          zh
                            ? "版本已恢复，请重新确认权限并启用。代码回退不会还原业务数据。"
                            : "Version restored. Review permissions to enable. Data is not rolled back.",
                        );
                      })
                    }
                  >
                    {zh ? "恢复此版本" : "Restore"}
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      ) : (
        <>
          <CollectionToolbar
            search={
              <Input
                label={zh ? "搜索市场" : "Search market"}
                hideLabel
                leftIcon={<Search size={16} />}
                placeholder={
                  zh ? "搜索插件名称或功能" : "Search plugins or features"
                }
                value={query}
                onChange={setQuery}
              />
            }
            filters={
              <>
                {extensionFilter}
                <div
                  className="market-categories"
                  role="group"
                  aria-label={zh ? "插件分类" : "Category"}
                >
                  {[
                    "all",
                    ...new Set(
                      (catalog?.entries ?? [])
                        .map((entry) => entry.manifest.category)
                        .filter((value): value is string => !!value),
                    ),
                  ].map((value) => (
                    <Button
                      key={value}
                      variant={category === value ? "primary" : "quiet"}
                      aria-pressed={category === value}
                      onClick={() => setCategory(value)}
                    >
                      {value === "all"
                        ? zh
                          ? "全部"
                          : "All"
                        : categoryLabel(value)}
                    </Button>
                  ))}
                </div>
              </>
            }
          />
          <div className="market-results-label">
            {updates
              ? zh
                ? `${entries.length} 个可下载更新 · ${pendingUpdates.length} 个待应用`
                : `${entries.length} available updates · ${pendingUpdates.length} ready to apply`
              : zh
                ? `${entries.length} 个插件`
                : `${entries.length} plugins`}
            <span>
              {updates
                ? zh
                  ? "让已安装插件保持最新"
                  : "Keep installed plugins up to date"
                : zh
                  ? "为你的工作台添加新能力"
                  : "Make your workspace your own"}
            </span>
          </div>
          <CardGrid className="market-catalog-grid">
            {entries.map((entry) => {
              const manifest = localizeMetadata(entry.manifest, i18n.language);
              return (
                <CatalogCard
                  key={manifest.id}
                  title={manifest.name}
                  description={manifest.description}
                  icon={
                    <ExtensionIcon
                      kind={manifest.kind === "skill" ? "skill" : "plugin"}
                      bare
                      icon={manifest.icon}
                      {...(manifest.category
                        ? { category: manifest.category }
                        : {})}
                    />
                  }
                  badge={
                    find(manifest.id)?.origin === "bundled"
                      ? zh
                        ? "内置"
                        : "Built-in"
                      : undefined
                  }
                  metadata={
                    <>
                      {categoryLabel(manifest.category)}
                      {find(manifest.id) && (
                        <span className="market-installed-label">
                          {zh ? "已安装" : "Installed"}
                        </span>
                      )}
                    </>
                  }
                  action={action(entry, true)}
                  onOpen={() => setSelected(entry)}
                >
                  {renderProgress(manifest.id)}
                </CatalogCard>
              );
            })}
          </CardGrid>
          {!loading && !entries.length && (
            <DialogNotice>
              <Package size={20} />
              <span>
                {updates
                  ? query.trim() || category !== "all"
                    ? zh
                      ? "没有匹配的可下载更新，请调整搜索或分类。"
                      : "No matching updates. Adjust the search or category."
                    : pendingUpdates.length
                      ? zh
                        ? "已下载的更新等待重启生效，暂无其他可下载更新。"
                        : "Downloaded updates await restart. No other updates are available."
                      : zh
                        ? "暂无可下载更新，点击“检查更新”获取最新版本。"
                        : "No updates available. Select Check updates to check for new versions."
                  : zh
                    ? query.trim() || category !== "all"
                      ? "没有匹配的插件，请调整搜索或分类。"
                      : "目录暂无插件，请刷新目录或添加插件来源。"
                    : "No matches. Refresh the catalog."}
              </span>
            </DialogNotice>
          )}
        </>
      )}
    </SettingsPage>
  );
}
