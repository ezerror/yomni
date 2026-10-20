import type { PluginManifest } from "@modera/contracts";
import {
  PanelRight,
  PanelTop,
  LayoutTemplate,
  ShieldCheck,
  Settings,
} from "@modera/ui/icons";
import { useTranslation } from "react-i18next";

export function ExtensionPoints({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const points = [
    ...new Set([
      ...(manifest.extensions ?? []).map((point) =>
        point === "ui.panel" ? ("panel" as const) : point,
      ),
      ...(manifest.settings ? ["settings" as const] : []),
      ...(manifest.hostInjection ? ["host.inject" as const] : []),
      ...(manifest.declarations?.provides?.ui?.some(
        (entry) => entry.messagePresentation === true,
      )
        ? ["message" as const]
        : []),
    ]),
  ];
  const labels = {
    workbench: [LayoutTemplate, "工作台", "Workbench"],
    panel: [PanelRight, "侧边栏", "Sidebar"],
    message: [LayoutTemplate, "消息正文", "Message body"],
    "composer.environment": [
      Settings,
      "输入区环境配置",
      "Composer environment",
    ],
    "conversation.composer": [LayoutTemplate, "输入区", "Composer"],
    "window.overlay": [LayoutTemplate, "窗口覆盖层", "Window overlay"],
    "conversation.header": [PanelTop, "顶栏右侧", "Header actions"],
    "conversation.before-composer": [
      PanelTop,
      "对话输入框上方",
      "Above chat input",
    ],
    "conversation.stage": [LayoutTemplate, "对话舞台", "Conversation stage"],
    "tool.result": [LayoutTemplate, "工具结果", "Tool results"],
    "tool.approval": [ShieldCheck, "工具审批展示", "Approval content"],
    settings: [Settings, "设置页面", "Settings page"],
    "host.inject": [
      LayoutTemplate,
      "高权限宿主注入",
      "Privileged host injection",
    ],
  } as const;
  return (
    <section className="extension-points">
      <h3>{zh ? "界面扩展" : "UI extensions"}</h3>
      <div>
        {points.length ? (
          points.map((point) => {
            const [Icon, cn, en] = labels[point];
            return (
              <span key={point}>
                <Icon size={15} />
                {zh ? cn : en}
              </span>
            );
          })
        ) : (
          <small>{zh ? "未声明界面扩展" : "No UI extensions declared"}</small>
        )}
      </div>
    </section>
  );
}
