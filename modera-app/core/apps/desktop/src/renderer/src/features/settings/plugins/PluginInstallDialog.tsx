import { Download } from "@modera/ui/icons";
import { useTranslation } from "react-i18next";
import {
  localizeMetadata,
  type PluginInstallPlan,
  type PluginStatus,
} from "@modera/contracts";
import { Button, Dialog, DialogNotice, DialogSection } from "@modera/ui";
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
      icon={<Download size={21} />}
      title={zh ? "确认插件与依赖安装" : "Review plugin installation"}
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
          ? "必需依赖已包含在清单中，可选依赖不会自动安装。确认后统一授权；启用主插件时会启用已授权的必需依赖。"
          : "Required dependencies are included; optional dependencies are skipped. Confirmation approves this complete set. Enabling the plugin also enables its approved required dependencies."}
      </p>
      {plan.items.some(
        (item) => item.reviewRequired && !item.manifest.lightweight,
      ) && (
        <DialogNotice tone="warning">
          {zh
            ? "Node 插件可直接操作本机文件、网络和进程；PAL 权限只限制其调用宿主能力，本轮不提供系统隔离。"
            : "Node plugins can access local files, network and processes. PAL permissions govern host API calls; no system isolation is provided."}
        </DialogNotice>
      )}
      {plan.items.map((item) => {
        const manifest = localizeMetadata(item.manifest, i18n.language);
        return (
          <DialogSection
            key={manifest.id}
            title={`${manifest.name} · ${manifest.version} · ${actions[item.action]}`}
          >
            <p>
              <code>{item.entry?.packageName ?? manifest.name}</code>
            </p>
            <ExtensionPoints manifest={manifest} />
            <PluginAccessCatalog
              manifest={manifest}
              installed={installed}
              available={plan.items.map((planned) => planned.manifest)}
              compact
            />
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
            <ul className="plugin-trust-permissions">
              {item.permissions.length ? (
                item.permissions.map((permission) => (
                  <li key={permission}>
                    <span>{t(`trust.${permission}`)}</span>
                    <code>{permission}</code>
                  </li>
                ))
              ) : (
                <li>
                  {zh
                    ? item.reviewRequired
                      ? "不申请额外权限"
                      : "复用已有授权"
                    : item.reviewRequired
                      ? "No additional permissions"
                      : "Existing approval reused"}
                </li>
              )}
            </ul>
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
      {plan.restartRequired && (
        <DialogNotice>
          {zh
            ? "涉及正在运行的插件，整个安装组将在下次启动时生效。"
            : "Running plugins are involved; the complete set will apply on the next launch."}
        </DialogNotice>
      )}
      <DialogNotice tone="warning">{t("trust.warning")}</DialogNotice>
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </Dialog>
  );
}
