import { PluginPresentation, PluginInformation } from "./PluginPresentation";
import { useEffect, useState } from "react";
import {
  Download,
  RefreshCw,
  ArrowLeft,
  Package,
  Search,
  SlidersHorizontal,
  Check,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginMarketSnapshot,
  type PluginMarketEntry,
  type PluginPackageRecord,
  type PluginInstallPlan,
} from "@modera/contracts";
import { usePluginSettings } from "./usePluginSettings";
import { pluginApi, pluginMarketApi } from "../../../app/plugin-api";
import { PluginInstallDialog } from "./PluginInstallDialog";
import { PluginUninstallDialog } from "./PluginUninstallDialog";
import { ExtensionIcon } from "./ExtensionVisuals";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardGrid,
  CardHeader,
  CardMedia,
  CardTitle,
  DialogNotice,
  Input,
  Select,
  Textarea,
} from "@modera/ui";
import { Form, FormItem, SettingsPage } from "@modera/ui/settings";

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
}: {
  projectId: string;
  updates: boolean;
  onInstalled: (id?: string) => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {
    snapshot: installed,
    busy,
    error,
    perform,
  } = usePluginSettings(projectId);
  const [catalog, setCatalog] = useState<PluginMarketSnapshot>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [repository, setRepository] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [selected, setSelected] = useState<PluginMarketEntry>();
  const [sourceOpen, setSourceOpen] = useState(false);
  const [uninstallId, setUninstallId] = useState<string>();
  const [installPlan, setInstallPlan] = useState<PluginInstallPlan>();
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
  const [history, setHistory] = useState<PluginPackageRecord[]>([]);
  const refresh = async (remote: boolean) => {
    setLoading(true);
    setFailure("");
    setNotice("");
    try {
      const result = await window.modera.plugins.market.snapshot(remote);
      setCatalog(result);
      setSourceUrl(result.source.url);
      setPublicKey(result.source.publicKey);
    } catch (cause) {
      setFailure(String(cause));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void refresh(false);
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
    version(catalog.hostVersion, entry.maxHostVersion) < 0 &&
    (entry.platforms.includes("any") ||
      entry.platforms.includes(catalog.platform));
  const find = (id: string) =>
    installed.plugins.find((item) => item.manifest.id === id);
  const entries = (catalog?.entries ?? []).filter((entry) => {
    const item = find(entry.manifest.id),
      localized = localizeMetadata(entry.manifest, i18n.language);
    return (
      (!updates ||
        (item?.package &&
          version(entry.manifest.version, item.manifest.version) > 0)) &&
      (category === "all" || entry.manifest.category === category) &&
      [localized.name, localized.description, entry.manifest.id]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase())
    );
  });
  const install = (entry: PluginMarketEntry) => {
    if (busy || installingId) return;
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
    setInstallingId(plan.rootId);
    void perform(async () => {
      await pluginMarketApi.confirmInstall(plan.token);
      setInstallPlan(undefined);
      setHistory(await pluginMarketApi.versions(entry.manifest.id));
      const next = await window.modera.plugins.market.snapshot();
      setCatalog(next);
      if (next.pendingUpdates?.some((item) => item.id === entry.manifest.id)) {
        setNotice(
          zh
            ? "更新已下载，重启后生效。"
            : "Update downloaded; restart to apply.",
        );
        return;
      }
      setNotice(
        zh
          ? "安装完成，权限已统一确认。请到“已安装”启用。"
          : "Installed and permissions approved. Enable in Installed.",
      );
    }).finally(() => {
      setInstallingId(undefined);
      setInstallPlan(undefined);
    });
  };
  const action = (entry: PluginMarketEntry) => {
    const item = find(entry.manifest.id);
    const newer =
      item && version(entry.manifest.version, item.manifest.version) > 0;
    const disabled =
      loading ||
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
              {zh ? "更新" : "Update"}
            </Button>
          )}
          <Button variant="quiet" onClick={() => onInstalled(item.manifest.id)}>
            {zh ? "管理" : "Manage"}
          </Button>
          {(item.removable ?? item.origin === "installed") && (
            <Button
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
            ? "下载安装"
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
      description={
        zh
          ? "按需添加能力，让工作台保持轻巧。"
          : "Add the capabilities you need."
      }
      actions={
        !selected ? (
          <div className="market-header-actions">
            <Button
              variant="quiet"
              className="market-source-toggle"
              aria-expanded={sourceOpen || !catalog?.source.url}
              onClick={() => setSourceOpen(!sourceOpen)}
            >
              <SlidersHorizontal size={15} />
              {zh ? "旧版签名源" : "Signed source"}
            </Button>
            <Button
              variant="outline"
              disabled={loading || busy || !catalog?.source.url}
              onClick={() => void refresh(true)}
            >
              <RefreshCw size={14} />
              {loading
                ? zh
                  ? "正在获取…"
                  : "Loading…"
                : zh
                  ? "刷新目录"
                  : "Refresh"}
            </Button>
          </div>
        ) : undefined
      }
    >
      {installPlan && (
        <PluginInstallDialog
          plan={installPlan}
          busy={busy || !!installingId}
          error={error}
          onCancel={() => setInstallPlan(undefined)}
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
            error={error}
            onCancel={() => setUninstallId(undefined)}
            onConfirm={() =>
              void perform(async () => {
                await pluginApi.remove(item.manifest.id);
                setUninstallId(undefined);
                setNotice(zh ? "插件已卸载。" : "Plugin uninstalled.");
              })
            }
          />
        ))}
      {(failure || error || catalog?.error) && (
        <DialogNotice tone="error">
          {failure ||
            error ||
            (zh
              ? "部分插件仓库暂时无法访问，请刷新目录重试。已有插件仍可使用。"
              : "Some plugin repositories are unavailable. Refresh to retry. Installed plugins remain available.")}
          {!failure && !error && catalog?.error && (
            <details>
              <summary>{zh ? "技术详情" : "Technical details"}</summary>
              <pre
                style={{
                  maxHeight: 180,
                  overflow: "auto",
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {catalog.error}
              </pre>
            </details>
          )}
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
      <Form>
        <FormItem
          label={zh ? "添加 GitHub 插件仓库" : "Add GitHub plugin repository"}
        >
          <div className="market-repository-row">
            <Input
              label={zh ? "GitHub 仓库" : "GitHub repository"}
              hideLabel
              value={repository}
              onChange={setRepository}
              placeholder="OWNER/REPO"
            />
            <Button
              disabled={busy || loading || !repository.trim()}
              onClick={() =>
                void perform(async () => {
                  await pluginMarketApi.addRepository(repository);
                  setRepository("");
                  await refresh(false);
                })
              }
            >
              {zh ? "添加到市场" : "Add to market"}
            </Button>
          </div>
        </FormItem>
      </Form>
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
      {!!catalog?.pendingUpdates?.length && (
        <DialogNotice>
          {zh
            ? "更新已下载，下次启动应用。"
            : "Updates downloaded; applied on next launch."}{" "}
          {catalog.pendingUpdates
            .map((item) => `${item.id} ${item.version}`)
            .join(", ")}
          <Button
            variant="quiet"
            size="small"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                await pluginMarketApi.cancelPending();
                setCatalog(await window.modera.plugins.market.snapshot());
              })
            }
          >
            {zh ? "取消全部待生效安装" : "Cancel all pending installations"}
          </Button>
        </DialogNotice>
      )}
      {(sourceOpen || (catalog && !catalog.source.url)) && (
        <div className="market-source">
          <p>
            {zh
              ? "填写发布者提供的 HTTPS 目录地址与 Ed25519 公钥。公钥用于验证发布身份；不需要服务器账号或私钥。"
              : "Use the publisher's HTTPS catalog URL and Ed25519 public key. No server credentials or private key needed."}
          </p>
          <Form>
            <FormItem label={zh ? "目录地址" : "Catalog URL"}>
              <Input
                label={zh ? "目录地址" : "Catalog URL"}
                hideLabel
                value={sourceUrl}
                onChange={setSourceUrl}
                placeholder="https://github.com/OWNER/REPO/releases/latest/download/catalog.json"
              />
            </FormItem>
            <FormItem label={zh ? "发布公钥" : "Publisher public key"}>
              <Textarea
                label={zh ? "发布公钥" : "Publisher public key"}
                hideLabel
                value={publicKey}
                onChange={(event) => setPublicKey(event.target.value)}
                rows={3}
              />
            </FormItem>
          </Form>
          <Button
            variant="primary"
            disabled={busy || loading}
            onClick={() =>
              void perform(async () => {
                await pluginMarketApi.configure({
                  url: sourceUrl.trim(),
                  publicKey: publicKey.trim(),
                });
                setSelected(undefined);
                await refresh(true);
                setSourceOpen(false);
              })
            }
          >
            {zh ? "保存并获取目录" : "Save and fetch"}
          </Button>
        </div>
      )}
      {selected && selectedManifest ? (
        <div className="market-detail extension-detail">
          {!!selected.compatibilityIssues?.length && (
            <DialogNotice tone="error">
              {selected.compatibilityIssues.join("; ")}
            </DialogNotice>
          )}
          <PluginPresentation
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
            ≤ v &lt; {selected.maxHostVersion} ·{" "}
            {(selected.bytes / 1024 / 1024).toFixed(1)} MB
          </p>
          <h3>{zh ? "请求的权限" : "Requested permissions"}</h3>
          <p>
            {selected.manifest.permissions.join(" · ") ||
              (zh ? "无额外权限" : "No additional permissions")}
          </p>
          <p className="extension-footnote">
            {zh
              ? "下载安装不会执行插件。启用时需确认信任；后端插件是可信 Node 代码，并非系统沙箱。更新和回退前请先在所有项目中停用插件。"
              : "Installation does not execute code. Enable only trusted plugins. Disable in all scopes before updating or rolling back."}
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
          <div className="market-filters">
            <Input
              label={zh ? "搜索市场" : "Search market"}
              hideLabel
              leftIcon={<Search size={16} />}
              placeholder={zh ? "搜索插件名称或功能" : "Search plugins"}
              value={query}
              onChange={setQuery}
            />
            <Select
              label={zh ? "插件分类" : "Category"}
              width="compact"
              value={category}
              onValueChange={setCategory}
              options={[
                { value: "all", label: zh ? "全部分类" : "All categories" },
                ...[
                  ...new Set(
                    catalog?.entries
                      .map((entry) => entry.manifest.category)
                      .filter(Boolean),
                  ),
                ].map((value) => ({
                  value: value!,
                  label: categoryLabel(value),
                })),
              ]}
            />
          </div>
          <div className="market-results-label">
            {zh ? `${entries.length} 个插件` : `${entries.length} plugins`}
            <span>
              {zh ? "为你的工作台添加新能力" : "Make your workspace your own"}
            </span>
          </div>
          <CardGrid columns={2} className="market-grid">
            {entries.map((entry) => {
              const manifest = localizeMetadata(entry.manifest, i18n.language);
              return (
                <Card
                  interactive
                  className="market-card"
                  data-category={manifest.category}
                  key={manifest.id}
                  role="button"
                  tabIndex={0}
                  aria-label={manifest.name}
                  onClick={(event) => {
                    if (
                      !(event.target as HTMLElement).closest(
                        "button,a,input,select,textarea",
                      )
                    )
                      setSelected(entry);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.target === event.currentTarget &&
                      (event.key === "Enter" || event.key === " ")
                    ) {
                      event.preventDefault();
                      setSelected(entry);
                    }
                  }}
                >
                  <div className="market-card-info">
                    <CardHeader>
                      {manifest.icon?.startsWith("data:image/") ? (
                        <ExtensionIcon
                          kind="plugin"
                          bare
                          large
                          icon={manifest.icon}
                        />
                      ) : (
                        <CardMedia>
                          <ExtensionIcon
                            kind="plugin"
                            bare
                            icon={manifest.icon}
                          />
                        </CardMedia>
                      )}
                      <div>
                        <CardTitle>{manifest.name}</CardTitle>
                        <CardDescription>
                          {manifest.description}
                        </CardDescription>
                      </div>
                    </CardHeader>
                  </div>
                  <CardContent>
                    v{manifest.version} · {sizeLabel(entry.bytes)}
                  </CardContent>
                  <CardFooter>
                    <span className="market-card-status">
                      {find(manifest.id) ? (
                        <>
                          <Check size={12} />
                          {find(manifest.id)?.origin === "bundled" &&
                          !find(manifest.id)?.removable
                            ? zh
                              ? "自带"
                              : "Built-in"
                            : zh
                              ? "已安装"
                              : "Installed"}
                        </>
                      ) : (
                        categoryLabel(manifest.category)
                      )}
                    </span>
                    {action(entry)}
                  </CardFooter>
                </Card>
              );
            })}
          </CardGrid>
          {!entries.length && (
            <DialogNotice>
              <Package size={20} />
              <span>
                {!catalog?.source.url
                  ? zh
                    ? "尚未配置下载源，也可以从本地安装插件包。"
                    : "Configure a download source or install a local package."
                  : updates
                    ? zh
                      ? "没有可用更新，点击刷新检查最新版本。"
                      : "No updates. Refresh to check."
                    : zh
                      ? "暂无匹配插件，点击刷新获取目录。"
                      : "No matches. Refresh the catalog."}
              </span>
            </DialogNotice>
          )}
        </>
      )}
    </SettingsPage>
  );
}
