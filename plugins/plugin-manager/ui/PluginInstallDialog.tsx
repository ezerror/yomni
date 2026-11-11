import { Download } from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginInstallPlan,
  type PluginStatus,
} from "@yomni/contracts";
import { Button } from "@yomni/ui/primitives";
import { Dialog, DialogNotice, DialogSection } from "@yomni/ui/dialog";
import { ExtensionPoints } from "./ExtensionPoints";
import { PluginAccessCatalog } from "./PluginAccessCatalog";
export function PluginInstallDialog({
  plan,
  busy,
  error,
  installed = [],
  onCancel,
  onConfirm,
}: {
  plan: PluginInstallPlan;
  busy: boolean;
  error: string;
  installed?: readonly PluginStatus[];
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const actions = zh
    ? { install: "安装", update: "更新", reuse: "复用已安装" }
    : { install: "Install", update: "Update", reuse: "Reuse installed" };
  return (
    <Dialog
      open
      size="wide"
      className="plugin-install-review"
      icon={<Download size={21} />}
      title={zh ? "确认安装与授权" : "Review installation and access"}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onCancel}>
            {zh ? "取消" : "Cancel"}
          </Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm}>
            {busy
              ? zh
                ? "正在安装…"
                : "Installing…"
              : zh
                ? "确认安装与权限"
                : "Confirm installation and permissions"}
          </Button>
        </>
      }
    >
      <p>
        {zh
          ? `将安装 ${plan.items.filter((item) => item.action !== "reuse").length} 个插件。确认后统一授权；启用主插件时会启用已授权的必需依赖。`
          : `Install ${plan.items.filter((item) => item.action !== "reuse").length} plugin(s). Confirmation approves their access; enabling the main plugin also enables approved required dependencies.`}
      </p>
      {plan.items.some(
        (item) => item.reviewRequired && !item.manifest.lightweight,
      ) && (
        <DialogNotice tone="warning">
          {zh
            ? "Node 插件可直接操作本机文件、网络和进程；Yomni 权限只限制其调用宿主能力，本轮不提供系统隔离。"
            : "Node plugins can access local files, network and processes. Yomni permissions govern host API calls; no system isolation is provided."}
        </DialogNotice>
      )}
      {plan.items.map((item) => {
        const manifest = localizeMetadata(item.manifest, i18n.language);
        return (
          <DialogSection
            key={manifest.id}
            title={`${manifest.name} · ${manifest.version} · ${actions[item.action]}`}
          >
            <p className="plugin-install-package-name">
              <code>{item.entry?.packageName ?? manifest.name}</code>
            </p>
            <p className="plugin-install-summary">
              {zh
                ? item.reviewRequired
                  ? `宿主权限：${
                      item.permissions.length
                        ? item.permissions
                            .slice(0, 3)
                            .map((permission) => t(`trust.${permission}`))
                            .join("、")
                        : "无"
                    }${item.permissions.length > 3 ? ` 等 ${item.permissions.length} 项` : ""}`
                  : "复用已有授权"
                : item.reviewRequired
                  ? `Host access: ${
                      item.permissions.length
                        ? item.permissions
                            .slice(0, 3)
                            .map((permission) => t(`trust.${permission}`))
                            .join(", ")
                        : "none"
                    }${item.permissions.length > 3 ? ` and ${item.permissions.length - 3} more` : ""}`
                  : "Existing approval"}
            </p>
            <details className="plugin-install-details">
              <summary>
                {zh
                  ? "查看能力与权限详情"
                  : "Review capabilities and permissions"}
              </summary>
              <ExtensionPoints manifest={manifest} />
              <PluginAccessCatalog
                manifest={manifest}
                installed={installed}
                available={plan.items.map((planned) => planned.manifest)}
                compact
              />
              <ul className="plugin-trust-permissions">
                {item.permissions.length ? (
                  item.permissions.map((permission) => (
                    <li key={permission}>
                      <span>{t(`trust.${permission}`)}</span>
                      <code>{permission}</code>
                    </li>
                  ))
                ) : (
                  <li>{zh ? "不申请额外权限" : "No additional permissions"}</li>
                )}
              </ul>
            </details>
            {plan.dependencyBuilds?.find(
              (build) => build.pluginId === item.manifest.id,
            ) && (
              <DialogNotice>
                <p>
                  {zh
                    ? "确认安装将允许 pnpm 构建以下依赖："
                    : "Confirming installation allows pnpm to build these dependencies:"}
                </p>
                <ul>
                  {plan.dependencyBuilds
                    .find((build) => build.pluginId === item.manifest.id)!
                    .packages.map((name) => (
                      <li key={name}>
                        <code>{name}</code>
                      </li>
                    ))}
                </ul>
              </DialogNotice>
            )}
            {(manifest.hostInjection ||
              Object.keys(manifest.hostRenderers ?? {}).length > 0) &&
              item.reviewRequired && (
                <DialogNotice tone="warning">
                  {zh
                    ? "宿主注入可在主界面运行代码并读取和修改界面，请确认信任此插件。"
                    : "Host injection runs code in the main interface and can read or modify it. Approve only trusted plugins."}
                </DialogNotice>
              )}
          </DialogSection>
        );
      })}
      {plan.items.some(
        (item) =>
          item.action !== "reuse" &&
          installed.some(
            (current) =>
              current.manifest.id === item.manifest.id &&
              current.state === "active",
          ),
      ) && (
        <DialogNotice>
          {zh
            ? "更新会立即生效；涉及的插件将短暂停止，正在执行的插件任务会取消。"
            : "The update applies now. Affected plugins will briefly stop, and their running tasks will be cancelled."}
        </DialogNotice>
      )}
      <DialogNotice tone="warning">{t("trust.warning")}</DialogNotice>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </Dialog>
  );
}
