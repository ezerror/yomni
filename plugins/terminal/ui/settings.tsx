import { SettingsStepper } from "@yomni/ui/settings";
import { TerminalPreview } from "@yomni/ui/settings";
import { useEffect, useState } from "react";
import { FolderOpen } from "@yomni/ui/icons";
import {
  Button,
  DialogNotice,
  Input,
  Select,
  Switch,
  UiProvider,
} from "@yomni/ui";
import {
  FieldRow,
  Form,
  FormItem,
  SettingsColumns,
  SettingsPage,
  SettingsPanel,
} from "@yomni/ui/settings";
import "@yomni/ui/styles.css";
import { mountPlugin, useSettings } from "@yomni/plugin-sdk/react";
import { yomni } from "@yomni/plugin-sdk";
import { terminalLinkClickBehavior } from "./terminal-link-actions";

interface Detection {
  shells: { id: string; label: string; path: string }[];
  distributions: string[];
}

function TerminalSettings() {
  const settings = useSettings({ autoSave: true });
  const [detected, setDetected] = useState<Detection>({
    shells: [],
    distributions: [],
  });
  useEffect(() => {
    void yomni.ready().catch(() => {});
    void settings.run(async () =>
      setDetected(
        await yomni.command.execute<Detection>("yomni.terminal.detect", {}),
      ),
    );
  }, []);
  const t = (zh: string, en: string) => (settings.zh ? zh : en);
  const value = (key: string) => settings.values[key];
  const set = (key: string, next: string | number | boolean) =>
    settings.setValues((current) => ({ ...current, [key]: next }));
  const shell = String(value("integratedShell") ?? "auto");
  const shellOptions = [
    { value: "auto", label: t("自动检测", "Auto detect") },
    ...detected.shells.map((item) => ({
      value: item.path,
      label: item.label,
      description: item.path,
    })),
  ];
  if (shell !== "auto" && !shellOptions.some((item) => item.value === shell))
    shellOptions.push({
      value: shell,
      label: t("自定义 Shell", "Custom shell"),
      description: shell,
    });
  const browse = () =>
    void settings.run(async () => {
      const path = await yomni.settings.pickFile();
      if (path) set("integratedShell", path);
    });
  const number = (key: string, raw: string) => {
    if (raw !== "" && Number.isFinite(Number(raw))) set(key, Number(raw));
  };
  return (
    <UiProvider
      density="compact"
      theme={settings.snapshot?.theme?.mode ?? "system"}
      locale={settings.zh ? "zh-CN" : "en"}
      className="terminal-settings-ui yomni-settings-codex"
    >
      <SettingsPage
        title={t("终端设置", "Terminal settings")}
        actions={
          <span
            className="settings-save-feedback"
            role="status"
            aria-live="polite"
          >
            {settings.failed || settings.error ? "" : settings.message}
          </span>
        }
      >
        {!settings.config ? (
          <DialogNotice tone={settings.error ? "error" : "default"}>
            {settings.error || t("正在加载…", "Loading…")}
          </DialogNotice>
        ) : (
          <SettingsColumns columns={1}>
            <TerminalPreview
              shell={
                shellOptions.find((item) => item.value === shell)?.label ??
                shellOptions[0]!.label
              }
              font={String(value("fontFamily") || "monospace")}
              size={Number(value("fontSize"))}
              spacing={Number(value("lineHeight"))}
            />
            <SettingsPanel title={t("智能体环境", "Agent environment")}>
              <Form>
                <FormItem
                  variant="inline"
                  label={t("运行位置", "Run commands in")}
                  help={t(
                    "选择智能体在 Windows 上执行终端命令的位置。",
                    "Choose where agent terminal commands run on Windows.",
                  )}
                >
                  <Select
                    label={t("运行位置", "Run commands in")}
                    value={String(value("agentEnvironment"))}
                    onValueChange={(next) => set("agentEnvironment", next)}
                    options={[
                      {
                        value: "windows-native",
                        label: t("Windows 原生", "Windows native"),
                      },
                      {
                        value: "wsl",
                        label: "Windows Subsystem for Linux (WSL2)",
                      },
                    ]}
                  />
                </FormItem>
                {value("agentEnvironment") === "wsl" && (
                  <FormItem
                    variant="inline"
                    label={t("WSL 发行版", "WSL distribution")}
                  >
                    <Select
                      label={t("WSL 发行版", "WSL distribution")}
                      value={String(value("wslDistribution") || "default")}
                      onValueChange={(next) =>
                        set("wslDistribution", next === "default" ? "" : next)
                      }
                      options={[
                        {
                          value: "default",
                          label: t("系统默认", "System default"),
                        },
                        ...detected.distributions.map((item) => ({
                          value: item,
                          label: item,
                        })),
                      ]}
                    />
                  </FormItem>
                )}
              </Form>
            </SettingsPanel>
            <SettingsPanel title={t("集成终端", "Integrated terminal")}>
              <Form columns={2}>
                <FormItem
                  variant="inline"
                  controlWidth="long"
                  label={t("集成终端 Shell", "Integrated terminal shell")}
                  help={t(
                    "选择侧边栏中新终端使用的 Shell。它不会改变智能体环境。",
                    "Choose the shell for new sidebar terminals. This does not change the agent environment.",
                  )}
                  span="full"
                >
                  <FieldRow>
                    <Select
                      label={t("集成终端 Shell", "Integrated terminal shell")}
                      value={shell}
                      onValueChange={(next) => set("integratedShell", next)}
                      options={shellOptions}
                    />
                    <Button
                      variant="outline"
                      disabled={settings.busy}
                      onClick={browse}
                    >
                      <FolderOpen size={14} />
                      {t("浏览", "Browse")}
                    </Button>
                  </FieldRow>
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t("字体", "Font family")}
                  controlWidth="long"
                  span="full"
                >
                  <Input
                    label={t("字体", "Font family")}
                    hideLabel
                    value={String(value("fontFamily"))}
                    onChange={(next) => set("fontFamily", next)}
                  />
                </FormItem>
                <FormItem variant="inline" label={t("字号", "Font size")}>
                  <SettingsStepper
                    label={t("字号", "Font size")}
                    min={6}
                    max={72}
                    unit="px"
                    value={Number(value("fontSize"))}
                    onChange={(next) => number("fontSize", next)}
                  />
                </FormItem>
                <FormItem variant="inline" label={t("行高", "Line height")}>
                  <SettingsStepper
                    label={t("行高", "Line height")}
                    min={0.5}
                    max={3}
                    step={0.1}
                    value={Number(value("lineHeight"))}
                    onChange={(next) => number("lineHeight", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  span="full"
                  label={t("启用 GPU 渲染", "Enable GPU rendering")}
                >
                  <Switch
                    label={t("启用 GPU 渲染", "Enable GPU rendering")}
                    checked={Boolean(value("gpuRendering"))}
                    onCheckedChange={(next) => set("gpuRendering", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  span="full"
                  label={t(
                    "允许终端程序写入剪贴板",
                    "Allow TUI clipboard writes",
                  )}
                >
                  <Switch
                    label={t(
                      "允许终端程序写入剪贴板",
                      "Allow TUI clipboard writes",
                    )}
                    checked={value("allowTuiClipboard") !== false}
                    onCheckedChange={(next) => set("allowTuiClipboard", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  span="full"
                  label={t("读屏支持", "Screen reader support")}
                >
                  <Switch
                    label={t("读屏支持", "Screen reader support")}
                    checked={value("screenReaderMode") === true}
                    onCheckedChange={(next) => set("screenReaderMode", next)}
                  />
                </FormItem>
              </Form>
            </SettingsPanel>
            <SettingsPanel title={t("终端交互", "Terminal interaction")}>
              <Form>
                <FormItem variant="inline" label={t("点击链接", "Link click")}>
                  <Select
                    label={t("点击链接", "Link click")}
                    value={terminalLinkClickBehavior(
                      value("linkClickBehavior"),
                    )}
                    onValueChange={(next) => set("linkClickBehavior", next)}
                    options={[
                      {
                        value: "actions",
                        label: t("显示操作菜单", "Show actions"),
                      },
                      { value: "open", label: t("直接打开", "Open directly") },
                      {
                        value: "none",
                        label: t("仅组合键打开", "Open with Ctrl/Cmd"),
                      },
                    ]}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t("中键点击网址", "Middle-click a URL")}
                >
                  <Select
                    label={t("中键点击网址", "Middle-click a URL")}
                    value={terminalLinkClickBehavior(
                      value("middleLinkClickBehavior"),
                      "open",
                    )}
                    onValueChange={(next) =>
                      set("middleLinkClickBehavior", next)
                    }
                    options={[
                      { value: "open", label: t("直接打开", "Open directly") },
                      {
                        value: "actions",
                        label: t("显示操作菜单", "Show actions"),
                      },
                      {
                        value: "none",
                        label: t("交给终端", "Leave to terminal"),
                      },
                    ]}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t("网址打开位置", "Open URLs in")}
                >
                  <Select
                    label={t("网址打开位置", "Open URLs in")}
                    value={
                      value("openWebLinksInYomni") === false
                        ? "system"
                        : "yomni"
                    }
                    onValueChange={(next) =>
                      set("openWebLinksInYomni", next === "yomni")
                    }
                    options={[
                      { value: "yomni", label: "Yomni" },
                      {
                        value: "system",
                        label: t("系统浏览器", "System browser"),
                      },
                    ]}
                  />
                </FormItem>
                {value("openWebLinksInYomni") === false && (
                  <FormItem
                    variant="inline"
                    label={t(
                      "Shift+Ctrl/Cmd 点击网址时在 Yomni 中打开",
                      "Open URLs in Yomni with Shift+Ctrl/Cmd+click",
                    )}
                  >
                    <Switch
                      label={t(
                        "Shift+Ctrl/Cmd 点击网址时在 Yomni 中打开",
                        "Open URLs in Yomni with Shift+Ctrl/Cmd+click",
                      )}
                      checked={value("shiftOpensOtherWebBrowser") === true}
                      onCheckedChange={(next) =>
                        set("shiftOpensOtherWebBrowser", next)
                      }
                    />
                  </FormItem>
                )}
                <FormItem
                  variant="inline"
                  label={t("右键复制或粘贴", "Right-click to copy or paste")}
                  help={t(
                    "按住 Shift 右键可打开终端菜单。",
                    "Shift+right-click opens the terminal menu.",
                  )}
                >
                  <Switch
                    label={t("右键复制或粘贴", "Right-click to copy or paste")}
                    checked={value("rightClickPaste") === true}
                    onCheckedChange={(next) => set("rightClickPaste", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t("选中即复制", "Copy on selection")}
                >
                  <Switch
                    label={t("选中即复制", "Copy on selection")}
                    checked={value("copyOnSelect") === true}
                    onCheckedChange={(next) => set("copyOnSelect", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t(
                    "复制时去除公共缩进",
                    "Trim shared indentation when copying",
                  )}
                >
                  <Switch
                    label={t(
                      "复制时去除公共缩进",
                      "Trim shared indentation when copying",
                    )}
                    checked={value("trimSelectionGutter") !== false}
                    onCheckedChange={(next) => set("trimSelectionGutter", next)}
                  />
                </FormItem>
                <FormItem
                  variant="inline"
                  label={t("输入时滚动到底部", "Scroll to bottom on input")}
                >
                  <Switch
                    label={t("输入时滚动到底部", "Scroll to bottom on input")}
                    checked={value("scrollOnUserInput") !== false}
                    onCheckedChange={(next) => set("scrollOnUserInput", next)}
                  />
                </FormItem>
              </Form>
            </SettingsPanel>
          </SettingsColumns>
        )}
        {(settings.failed || settings.error) && (
          <DialogNotice tone={settings.failed ? "error" : "default"}>
            {settings.error || settings.message}
          </DialogNotice>
        )}
      </SettingsPage>
    </UiProvider>
  );
}
mountPlugin(<TerminalSettings />);
