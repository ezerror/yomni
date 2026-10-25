import { useState } from "react";
import { FolderOpen } from "@anypal/ui/icons";
import { Button, Input, Select, Switch, type Locale } from "@anypal/ui";
import { FieldRow, Form, FormItem, SettingsColumns, SettingsPage, SettingsPanel } from "@anypal/ui/settings";

/** Preview state only. Shell detection, file picking and persistence belong to the host. */
export default function TerminalSample({ locale }: { locale: Locale }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [environment, setEnvironment] = useState("windows-native");
  const [distribution, setDistribution] = useState("");
  const [shell, setShell] = useState("auto");
  const [fontFamily, setFontFamily] = useState("Cascadia Mono");
  const [fontSize, setFontSize] = useState("14");
  const [lineHeight, setLineHeight] = useState("1.4");
  const [gpu, setGpu] = useState(true);
  return <div className="sample-surface"><SettingsPage title={t("终端设置", "Terminal settings")} description={t("分别配置智能体命令环境和侧边栏集成终端。", "Configure the agent command environment and sidebar terminal independently.")}>
    <SettingsColumns columns={1} className="sample-terminal-panels">
      <SettingsPanel variant={"card"} title={t("智能体环境", "Agent environment")} description={t("选择智能体在 Windows 上执行命令的位置。", "Choose where agent commands run on Windows.")}>
        <Form columns={1}><FormItem variant={"stacked"} span={1} label={t("运行位置", "Run commands in")}><Select label={t("运行位置", "Run commands in")} value={environment} onValueChange={setEnvironment} options={[{ value: "windows-native", label: t("Windows 原生", "Windows native") }, { value: "wsl", label: "Windows Subsystem for Linux (WSL2)" }]} /></FormItem>
        {environment === "wsl" && <FormItem label={t("WSL 发行版", "WSL distribution")}><Select label={t("WSL 发行版", "WSL distribution")} value={distribution} onValueChange={setDistribution} options={[{ value: "default", label: t("系统默认", "System default") }, { value: "ubuntu", label: "Ubuntu" }, { value: "debian", label: "Debian" }]} /></FormItem>}</Form>
      </SettingsPanel>
      <SettingsPanel variant={"card"} title={t("集成终端", "Integrated terminal")} description={t("设置新终端使用的 Shell、字体和渲染方式。", "Set the shell, typography and rendering for new terminals.")}>
        <Form columns={2}>
        <FormItem label={t("集成终端 Shell", "Integrated terminal shell")} span="full"><FieldRow><Select label={t("集成终端 Shell", "Integrated terminal shell")} value={shell} onValueChange={setShell} options={[{ value: "auto", label: t("自动检测", "Auto detect") }, { value: "powershell", label: "PowerShell 7", description: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" }, { value: "cmd", label: "Command Prompt", description: "C:\\Windows\\System32\\cmd.exe" }, { value: "custom", label: t("自定义 Shell", "Custom shell") }]} /><Button variant="outline" onClick={() => setShell("custom")}><FolderOpen size={14} />{t("浏览", "Browse")}</Button></FieldRow></FormItem>
        {shell === "custom" && <FormItem label={t("Shell 路径", "Shell path")} span="full"><Input label={t("Shell 路径", "Shell path")} hideLabel placeholder="C:\\Tools\\shell.exe" /></FormItem>}
        <FormItem label={t("字体", "Font family")} span="full"><Input label={t("字体", "Font family")} hideLabel value={fontFamily} onChange={setFontFamily} /></FormItem>
        <FormItem label={t("字号", "Font size")}><Input label={t("字号", "Font size")} hideLabel type="number" min={6} max={72} step={1} unit="px" unitWidth="full" value={fontSize} onChange={setFontSize} /></FormItem>
        <FormItem label={t("行高", "Line height")}><Input label={t("行高", "Line height")} hideLabel type="number" min={0.5} max={3} step={0.1} value={lineHeight} onChange={setLineHeight} /></FormItem>
        <FormItem variant="inline" bordered span="full" label={t("启用 GPU 渲染", "Enable GPU rendering")}><Switch label={t("启用 GPU 渲染", "Enable GPU rendering")} checked={gpu} onCheckedChange={setGpu} /></FormItem>
        </Form>
      </SettingsPanel>
    </SettingsColumns>
  </SettingsPage></div>;
}
