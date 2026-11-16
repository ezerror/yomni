import type { PluginManifest } from "@yomni/contracts";
import {
  PanelRight,
  PanelTop,
  LayoutTemplate,
  ShieldCheck,
  Settings,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";

export function ExtensionPoints({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const points = [
    ...new Set([
      ...(manifest.extensions ?? []),
      ...(manifest.settings ? ["yomni.ui.settings" as const] : []),
      ...(manifest.hostInjection ? ["yomni.host.inject" as const] : []),
      ...(manifest.declarations?.provides?.ui?.some(
        (entry) => entry.messagePresentation === true,
      )
        ? ["message" as const]
        : []),
    ]),
  ];
  const labels = {
    "yomni.ui.workbench": [LayoutTemplate, "工作台", "Workbench"],
    "yomni.ui.panel": [PanelRight, "侧边栏", "Sidebar"],
    message: [LayoutTemplate, "消息正文", "Message body"],
    "yomni.composer.environment": [
      Settings,
      "输入区环境配置",
      "Composer environment",
    ],
    "yomni.conversation.composer": [LayoutTemplate, "输入区", "Composer"],
    "yomni.conversation.composer.dock": [
      PanelTop,
      "输入框下方",
      "Below chat input",
    ],
    "yomni.sidebar.footer.action": [
      PanelRight,
      "侧栏底部动作",
      "Sidebar footer action",
    ],
    "yomni.settings.general.item": [
      Settings,
      "通用设置行",
      "General settings item",
    ],
    "yomni.settings.theme.item": [Settings, "主题设置行", "Theme settings item"],
    "yomni.window.overlay": [LayoutTemplate, "窗口覆盖层", "Window overlay"],
    "yomni.conversation.welcome.hero": [
      LayoutTemplate,
      "欢迎页图案",
      "Welcome hero",
    ],
    "yomni.conversation.welcome.context": [
      LayoutTemplate,
      "欢迎页上下文",
      "Welcome context",
    ],
    "yomni.conversation.welcome.body": [
      LayoutTemplate,
      "欢迎页内容",
      "Welcome body",
    ],
    "yomni.conversation.header": [PanelTop, "顶栏右侧", "Header actions"],
    "yomni.conversation.before-composer": [
      PanelTop,
      "对话输入框上方",
      "Above chat input",
    ],
    "yomni.conversation.stage": [
      LayoutTemplate,
      "对话舞台",
      "Conversation stage",
    ],
    "yomni.tool.result": [LayoutTemplate, "工具结果", "Tool results"],
    "yomni.tool.approval": [ShieldCheck, "工具审批展示", "Approval content"],
    "yomni.ui.settings": [Settings, "设置页面", "Settings page"],
    "yomni.host.inject": [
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
