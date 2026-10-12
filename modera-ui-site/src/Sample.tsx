import { useState } from "react";
import { FileText, FolderOpen, Globe, Monitor, ScanSearch, Search, Shield } from "@modera/ui/icons";
import { Button, Input, Select, Switch, Textarea, type Locale } from "@modera/ui";
import { FieldRow, Form, FormItem, SettingsColumns, SettingsPage, SettingsPanel, SettingsSummary } from "@modera/ui/settings";
import chromeLogo from "./assets/browser-logos/chrome.svg";
import edgeLogo from "./assets/browser-logos/edge.svg";

const foundBrowsers = [
  { name: "Google Chrome", path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", logo: chromeLogo },
  { name: "Microsoft Edge", path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", logo: edgeLogo },
];

/** Local preview data; production settings and browser scanning stay in the host. */
export default function Sample({ locale, panelVariant, buttonVariant }: { locale: Locale; panelVariant: "card" | "preferences"; buttonVariant: "default" | "primary" | "quiet" }) {
  const t = (zh: string, en: string) => locale === "en" ? en : zh;
  const [proxy, setProxy] = useState(false);
  const [proxyUrl, setProxyUrl] = useState("");
  const [engine, setEngine] = useState("bing");
  const [timeout, setTimeoutValue] = useState(30);
  const [browserPath, setBrowserPath] = useState("");
  const [browsers, setBrowsers] = useState(foundBrowsers);
  const [blocked, setBlocked] = useState("");
  const [showLogs, setShowLogs] = useState(false);
  const stats = [
    { icon: <Globe size={16} />, value: proxy ? t("自定义代理", "Custom proxy") : t("跟随系统", "System proxy"), label: t("代理", "Proxy") },
    { icon: <Search size={16} />, value: engine, label: t("搜索引擎", "Search engine") },
    { icon: <Monitor size={16} />, value: browserPath || t("自动检测", "Auto detect"), label: t("浏览器", "Browser"), title: browserPath },
    { icon: <Shield size={16} />, value: String(blocked.split(/\s+/).filter(Boolean).length), label: t("屏蔽规则", "Blocked hosts") },
  ];
  return <div className="sample-surface"><SettingsPage
    title={t("代理和搜索引擎", "Proxy and search engines")}
    description={t("配置网络连接与网页搜索，应用于所有项目。", "Configure network access and web search for all projects.")}
  >
    <SettingsSummary items={stats} />
    <SettingsColumns columns={2}>
      <SettingsPanel variant={panelVariant} title={t("连接与搜索", "Connection and search")} description={t("控制网络出口、默认搜索来源和等待时间。", "Control network routing, the default search source and wait time.")}>
        <Form columns={2}>
          <FormItem variant={"inline"} span={"full"} label={t("自定义 HTTP 代理", "Custom HTTP proxy")} description={t("关闭时自动继承系统代理", "Uses the system proxy when disabled")}><Switch label={t("自定义 HTTP 代理", "Custom HTTP proxy")} checked={proxy} onCheckedChange={setProxy} /></FormItem>
          <FormItem span="full" label={t("代理地址", "Proxy URL")}><Input label={t("代理地址", "Proxy URL")} hideLabel disabled={!proxy} placeholder="http://127.0.0.1:7890" value={proxyUrl} onChange={setProxyUrl} /></FormItem>
          <FormItem label={t("搜索引擎", "Search engine")}><Select label={t("搜索引擎", "Search engine")} value={engine} onValueChange={setEngine} options={[{ value: "bing", label: "Bing" }, { value: "duckduckgo", label: "DuckDuckGo" }]} /></FormItem>
          <FormItem label={t("搜索超时（秒）", "Search timeout (seconds)")}><Input label={t("搜索超时（秒）", "Search timeout (seconds)")} hideLabel type="number" min={5} max={60} value={timeout} onChange={(value) => setTimeoutValue(Number(value))} /></FormItem>
        </Form>
      </SettingsPanel>
      <SettingsPanel variant={panelVariant} title={t("浏览器执行环境", "Browser runtime")} description={t("选择网页检索使用的浏览器，留空时自动寻找可用版本。", "Choose the browser used for web retrieval, or leave it empty for automatic detection.")}>
        <Form columns={1}><FormItem label={t("浏览器可执行文件路径", "Browser executable path")}><FieldRow><Input label={t("浏览器可执行文件路径", "Browser executable path")} hideLabel placeholder={t("留空自动检测 Chrome / Edge / Chromium", "Leave empty to detect Chrome / Edge / Chromium")} value={browserPath} onChange={setBrowserPath} /><Button variant={buttonVariant} onClick={() => setBrowserPath(foundBrowsers[0]!.path)}><FolderOpen size={14} />{t("浏览", "Browse")}</Button></FieldRow></FormItem></Form>
        <Button variant={buttonVariant} onClick={() => setBrowsers(foundBrowsers)}><ScanSearch size={14} />{t("检测可用浏览器", "Detect browsers")}</Button>
        {browsers.length > 0 && <div className="sample-browser-list">{browsers.map((browser) => <div className="sample-browser" key={browser.path}><img className="sample-browser-mark" src={browser.logo} width={24} height={24} alt="" /><span><strong>{browser.name}</strong><small>{browser.path}</small></span><Button variant={buttonVariant} size="small" disabled={browserPath === browser.path} onClick={() => setBrowserPath(browser.path)}>{browserPath === browser.path ? t("已选择", "Selected") : t("使用", "Use")}</Button></div>)}</div>}
      </SettingsPanel>
    </SettingsColumns>
    <SettingsColumns columns={2} className="sample-secondary-grid">
      <SettingsPanel variant={panelVariant} title={t("搜索边界", "Search boundaries")} description={t("为所有项目设置不可访问和不可出现在结果中的站点。", "Define sites that cannot be accessed or appear in results across projects.")}>
        <Form><FormItem label={t("屏蔽域名", "Blocked hosts")}><Textarea label={t("屏蔽域名", "Blocked hosts")} hideLabel rows={4} placeholder={t("每行一个域名，例如 example.com（包含子域名）", "One host per line, e.g. example.com (including subdomains)")} value={blocked} onChange={(event) => setBlocked(event.target.value)} hint={t("匹配的站点将从搜索结果中过滤，且无法被抓取。", "Matching sites are filtered from results and cannot be fetched.")} /></FormItem></Form>
      </SettingsPanel>
      <SettingsPanel variant={panelVariant} title={t("搜索诊断", "Search diagnostics")} description={t("查看连接、导航与内容提取的执行记录。", "Inspect connection, navigation and extraction events.")}>
        <Button variant={buttonVariant} onClick={() => setShowLogs(!showLogs)}><FileText size={14} />{t("读取最近日志", "Read recent logs")}</Button>
        {showLogs && <div className="sample-log"><small>{t("演示日志", "Demo log")}</small><pre>{t("暂无日志", "No logs yet")}</pre></div>}
      </SettingsPanel>
    </SettingsColumns>
  </SettingsPage></div>;
}
