import type { PluginManifest } from "@anypal/contracts";
import {
  PanelRight,
  PanelTop,
  LayoutTemplate,
  ShieldCheck,
  Settings,
} from "@anypal/ui/icons";
import { useTranslation } from "react-i18next";

export function ExtensionPoints({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const points = [
    ...new Set([
      ...(manifest.extensions ?? []),
      ...(manifest.settings ? ["pal.ui.settings" as const] : []),
      ...(manifest.hostInjection ? ["pal.host.inject" as const] : []),
      ...(manifest.declarations?.provides?.ui?.some(
        (entry) => entry.messagePresentation === true,
      )
        ? ["message" as const]
        : []),
    ]),
  ];
  const labels = {
    "pal.ui.workbench": [LayoutTemplate, "工作台", "Workbench"],
    "pal.ui.panel": [PanelRight, "侧边栏", "Sidebar"],
    message: [LayoutTemplate, "消息正文", "Message body"],
    "pal.composer.environment": [
      Settings,
      "输入区环境配置",
      "Composer environment",
    ],
    "pal.conversation.composer": [LayoutTemplate, "输入区", "Composer"],
    "pal.conversation.composer.dock": [
      PanelTop,
      "输入框下方",
      "Below chat input",
    ],
    "pal.sidebar.footer.action": [
      PanelRight,
      "侧栏底部动作",
      "Sidebar footer action",
    ],
    "pal.settings.general.item": [
      Settings,
      "通用设置行",
      "General settings item",
    ],
    "pal.settings.theme.item": [Settings, "主题设置行", "Theme settings item"],
    "pal.window.overlay": [LayoutTemplate, "窗口覆盖层", "Window overlay"],
    "pal.conversation.welcome.hero": [
      LayoutTemplate,
      "欢迎页图案",
      "Welcome hero",
    ],
    "pal.conversation.welcome.context": [
      LayoutTemplate,
      "欢迎页上下文",
      "Welcome context",
    ],
    "pal.conversation.welcome.body": [
      LayoutTemplate,
      "欢迎页内容",
      "Welcome body",
    ],
    "pal.conversation.header": [PanelTop, "顶栏右侧", "Header actions"],
    "pal.conversation.before-composer": [
      PanelTop,
      "对话输入框上方",
      "Above chat input",
    ],
    "pal.conversation.stage": [
      LayoutTemplate,
      "对话舞台",
      "Conversation stage",
    ],
    "pal.tool.result": [LayoutTemplate, "工具结果", "Tool results"],
    "pal.tool.approval": [ShieldCheck, "工具审批展示", "Approval content"],
    "pal.ui.settings": [Settings, "设置页面", "Settings page"],
    "pal.host.inject": [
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
