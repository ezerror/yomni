import { legacyUiSlotId, type PluginManifest } from "@yomni/contracts";
import {
  PanelRight,
  PanelTop,
  LayoutTemplate,
  ShieldCheck,
  Settings,
} from "@yomni/ui/icons";
import { useTranslation } from "react-i18next";

export function extensionPoints(manifest: PluginManifest) {
  const labels = {
    "yomni.app-conversations.workbenches": [
      LayoutTemplate,
      "工作台",
      "Workbench",
    ],
    "yomni.app-conversations.panels": [PanelRight, "侧边栏", "Sidebar"],
    message: [LayoutTemplate, "消息正文", "Message body"],
    "yomni.app-conversations.composer-environment": [
      Settings,
      "输入区环境配置",
      "Composer environment",
    ],
    "yomni.composer.controls": [LayoutTemplate, "输入区", "Composer"],
    "yomni.app-conversations.composer-edge": [
      PanelTop,
      "输入框边缘",
      "Composer edge",
    ],
    "yomni.composer.dock": [PanelTop, "输入框下方", "Below chat input"],
    "yomni.app-conversations.sidebar-footer": [
      PanelRight,
      "侧栏底部动作",
      "Sidebar footer action",
    ],
    "yomni.settings.general.items": [
      Settings,
      "通用设置行",
      "General settings item",
    ],
    "yomni.settings.theme.items": [
      Settings,
      "主题设置行",
      "Theme settings item",
    ],
    "yomni.app-conversations.window-overlays": [
      LayoutTemplate,
      "窗口覆盖层",
      "Window overlay",
    ],
    "yomni.app-conversations.welcome.hero": [
      LayoutTemplate,
      "欢迎页图案",
      "Welcome hero",
    ],
    "yomni.app-conversations.welcome.context": [
      LayoutTemplate,
      "欢迎页上下文",
      "Welcome context",
    ],
    "yomni.app-conversations.welcome.body": [
      LayoutTemplate,
      "欢迎页内容",
      "Welcome body",
    ],
    "yomni.app-conversations.header": [PanelTop, "顶栏右侧", "Header actions"],
    "yomni.composer.before-input": [
      PanelTop,
      "对话输入框上方",
      "Above chat input",
    ],
    "yomni.app-conversations.stage": [
      LayoutTemplate,
      "对话舞台",
      "Conversation stage",
    ],
    "yomni.agent-tools.ui.tool.result": [
      LayoutTemplate,
      "工具结果",
      "Tool results",
    ],
    "yomni.agent-tools.ui.tool.approval": [
      ShieldCheck,
      "工具审批展示",
      "Approval content",
    ],
    "yomni.ui.settings": [Settings, "设置页面", "Settings page"],
    "yomni.host.inject": [
      LayoutTemplate,
      "高权限宿主注入",
      "Privileged host injection",
    ],
  } as const;
  const points = new Set<string>();
  for (const ext of manifest.extensions ?? [])
    points.add(ext === "yomni.ui.settings" ? ext : legacyUiSlotId(ext));
  if (manifest.settings) points.add("yomni.ui.settings");
  if (manifest.hostInjection) points.add("yomni.host.inject");
  for (const { target, content } of manifest.declarations?.consumes?.slots ??
    []) {
    if ("slot" in target && Object.hasOwn(labels, target.slot))
      points.add(target.slot);
    if (content.messagePresentation === true) points.add("message");
  }
  if (
    manifest.declarations?.provides?.ui?.some(
      (entry) => entry.messagePresentation,
    )
  )
    points.add("message");
  return [...points]
    .filter((id) => Object.hasOwn(labels, id))
    .map((id) => {
      const [Icon, cn, en] = labels[id as keyof typeof labels];
      return { id, Icon, cn, en };
    });
}

export function ExtensionPoints({ manifest }: { manifest: PluginManifest }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const points = extensionPoints(manifest);
  return (
    <section className="extension-points">
      <h3>{zh ? "界面扩展" : "UI extensions"}</h3>
      <div>
        {points.length ? (
          points.map(({ id, Icon, cn, en }) => {
            return (
              <span key={id}>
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
