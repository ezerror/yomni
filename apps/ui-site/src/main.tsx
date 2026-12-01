import { StrictMode, useEffect, useState, type ComponentType, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { Blocks, Bot, Check, Copy, LayoutGrid, Monitor, Moon, Palette, Settings2, Sun, X } from "@yomni/ui/icons";
import { appearancePresets, resolveAppearance, type Appearance, AnimatedSidebar, AnimatedSidebarContent, AnimatedSidebarGroup, AnimatedSidebarItem, AnimatedSidebarProvider, Tabs, TabsList, TabsTrigger, UiProvider, type Density, type Locale, type Theme } from "@yomni/ui";
import { catalog, compoundApiSections, type ComponentDoc } from "@yomni/ui/catalog";
import Sample from "./Sample";
import ThemeSample from "./ThemeSample";
import TerminalSample from "./TerminalSample";
import BrowserSample from "./BrowserSample";
import PluginSample from "./PluginSample";
import PluginDetailSample from "./PluginDetailSample";
import PluginTrustSample from "./PluginTrustSample";
import GeneralSample from "./GeneralSample";
import ModelSample from "./ModelSample";
import SettingsWorkspaceSample from "./SettingsWorkspaceSample";
import UsageSample from "./UsageSample";
import ChatAppSample from "./ChatAppSample";
import ToolsComponentsPage, { toolCategories, toolTitle } from "./ToolsComponentsPage";
import { definitions as toolDefinitions, groupNames as toolGroupNames, ToolGlyph } from "./ToolGalleryData";
import CodeView from "./CodeView";
import { SampleInspect } from "./SampleInspect";
import sampleSource from "./Sample.tsx?raw";
import themeSource from "./ThemeSample.tsx?raw";
import terminalSource from "./TerminalSample.tsx?raw";
import browserSource from "./BrowserSample.tsx?raw";
import pluginSource from "./PluginSample.tsx?raw";
import pluginDetailSource from "./PluginDetailSample.tsx?raw";
import pluginTrustSource from "./PluginTrustSample.tsx?raw";
import generalSource from "./GeneralSample.tsx?raw";
import modelSource from "./ModelSample.tsx?raw";
import usageSource from "./UsageSample.tsx?raw";
import chatSource from "./ChatAppSample.tsx?raw";
import "@yomni/ui/styles.css";
import "./site.css";

const demos: Record<string, { default: ComponentType }> = { ...import.meta.glob<{ default: ComponentType }>("./demos/*.tsx", { eager: true }), ...import.meta.glob<{ default: ComponentType }>("./components/previews/motion/*.preview.tsx", { eager: true }) };
const sources: Record<string, string> = { ...import.meta.glob<string>("./demos/*.tsx", { eager: true, query: "?raw", import: "default" }), ...import.meta.glob<string>("./components/previews/motion/*.preview.tsx", { eager: true, query: "?raw", import: "default" }) };
const colors = ["#ef6624", "#6e49d8", "#0969c9", "#19834a", "#df8c15", "#cf4e0a", "#d93962", "#dd0934", "#008783", "#4046c9", "#70b71a"];
const route = () => location.hash.slice(1) || "/components";
const names: Record<string, string> = { button: "Button", "chat-toolbar-button": "ChatToolbarButton", input: "Input", select: "Select", combobox: "Combobox", "multi-select": "MultiSelect", switch: "Switch", dialog: "Dialog", "action-tile": "ActionTile", "manage-item": "ManageItem", card: "Card", "animated-sidebar": "AnimatedSidebar", "panel-dock": "PanelDock", "settings-workspace": "SettingsWorkspace", "toggle-row": "ToggleRow", tabs: "Tabs", "settings-panel": "SettingsPanel", form: "Form", "settings-columns": "SettingsColumns", "settings-page": "Settings", "token-activity": "TokenActivity", charts: "Charts", "chat-app": "ChatApp", "conversation-list": "ConversationList", "chat-empty-state": "ChatEmptyState", "prompt-input": "PromptInput", "chat-topbar": "ChatTopbar", "scroll-area": "ScrollArea", "popover-morph": "PopoverMorph", menu: "Menu", "agent-tool-results": "AgentToolResults" };
const descriptions: Record<string, [string, string, string]> = {
  "extension-access-catalog": ["Plugin data and operations grouped by domain, with effect tags and current state.", "Supply the same presentation rows from the host or an independent plugin. Search and effect filters cover requested and provided capabilities.", "Resolve declarations and permissions in the caller; do not add plugin-specific grouping to this component."],
  button: ["Lightweight actions from the existing settings page.", "Use for regular, primary and quiet actions.", "Avoid inventing another style for every action."],
  input: ["Standard labeled text inputs.", "Use for URLs, timeouts and multiline hosts.", "Do not replace a label with a placeholder."],
  select: ["The single standard dropdown across the UI.", "Pass options from the caller; keyboard behavior is built in.", "Do not create a settings-only Select."],
  combobox: ["Searchable single selection with groups and keyboard navigation.", "Use when the option list needs search.", "Use Select for a short fixed list."],
  "multi-select": ["Searchable multiple selection with removable chips.", "Use when several options can be selected.", "Use a single-choice component for one value."],
  switch: ["A standard binary switch.", "Use for preferences that take effect immediately.", "Do not use a switch for a one-time action."],
  dialog: ["A dialog with focus management.", "Use for actions that need a clear completion or cancellation.", "Do not use a dialog for ordinary navigation."],
  "manage-item": ["A reusable row for extensions and services.", "Combine icon, details, status and actions in a management list.", "Keep business operations in the page."],
  card: ["Compositional cards and responsive grids.", "Combine header, media, content and footer for marketplace entries.", "Keep installation logic in the page."],
  "panel-dock": ["Composable extension panel chrome with closable tabs and a resize handle.", "Use for terminal, browser, file and plugin panels.", "Keep plugin loading and panel lifecycle in the host."],
  "action-tile": ["An icon-led action or management entry.", "Use in settings pages for navigation or management tasks.", "Use a regular button for form actions."],
  "toggle-row": ["A setting row with a standard switch.", "Use when a switch needs a label and explanation.", "Keep persistence in the calling page."],
  tabs: ["Pill, segment and underline tabs with a moving indicator.", "Use for content sections or a few exclusive choices.", "Do not use for multiple selection."],
  "settings-panel": ["The responsive small settings panel.", "Compose standard controls inside it.", "Keep business fields out of the container."],
  form: ["A one- or two-column form made of key-value items.", "Compose standard controls inside a SettingsPanel.", "Keep persistence in the calling page."],
  "settings-columns": ["One- or two-column layout for SettingsPanel groups.", "Choose panel columns independently from the Form inside each panel.", "Do not duplicate panel grids in every page."],
  "settings-page": ["Page title, summary metrics and responsive panel layout.", "Compose product settings from SettingsPage, SettingsSummary and SettingsColumns.", "Keep data access in the calling page."],
  "token-activity": ["A 53-week token activity view.", "Pass real daily token totals.", "Do not fetch business data inside the component."],
};
const propDescriptions: Record<string, string> = {
  variant: "Visual priority or panel style.", size: "Control height.", loading: "Busy state.", ripple: "Optional press ripple.", error: "Validation error.", success: "Success state.", "leftIcon / rightIcon": "Leading or trailing content.", reserveErrorLine: "Reserve space for feedback.", filter: "Optional search filter.", "open / onOpenChange": "Controlled open state.", label: "Visible or accessible control name.", hint: "Supporting text.", unit: "Visible numeric unit.", hideLabel: "Visually hide a redundant inner label.", "min / max / step": "Native numeric bounds and increment.", "…native": "Native input attributes.", value: "Current selection.", options: "Available options.", onValueChange: "Selection callback.", checked: "Current state.", onCheckedChange: "State change callback.", description: "Supporting text.", title: "Panel or page title.", children: "Nested content.", days: "Daily token totals.", mode: "Controlled activity view.", "items": "Summary metrics, each with an icon, value and label.", "actions?": "Actions beside the page title.", "description?": "Optional supporting text.", "className?": "Optional CSS class.", "columns?": "One or two columns; responsive on narrow screens.", "columns": "Number of columns.", "variant?": "Stacked or inline key-value layout.", "span?": "Occupy one column or the full row.", "onSubmit?": "Optional submit handler; defaults to preventing navigation.",
};
function SiteCatalog({ sample, path, locale }: { sample: boolean; path: string; locale: Locale }) {
  const en = locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const tools = path === "/components/tools" || path.startsWith("/components/tools/");
  const samples = [["/sample/chat", t("主界面", "Chat app")], ["/sample/settings", t("完整设置界面", "Settings workspace")], ["/sample/general", t("通用设置", "General settings")], ["/sample/proxy-search", t("代理和搜索引擎设置", "Proxy and search settings")], ["/sample/theme", t("主题设置", "Theme settings")], ["/sample/terminal", t("终端设置", "Terminal settings")], ["/sample/browser", t("浏览器设置", "Browser settings")], ["/sample/plugins", t("插件", "Plugins")], ["/sample/models", t("模型", "Models")], ["/sample/usage", t("用量统计", "Usage statistics")]] as const;
  const choose = (href: string) => { location.hash = href; };
  return <div className="site-catalog" aria-label={sample ? t("示例菜单", "Sample menu") : tools ? t("工具菜单", "Tool menu") : t("组件菜单", "Component menu")}><AnimatedSidebarProvider><AnimatedSidebar><AnimatedSidebarContent><div className="site-catalog-title">{sample ? "Sample" : tools ? "Tools" : "Components"}</div>{sample ? <AnimatedSidebarGroup label={t("设置页面", "Settings pages")}>{samples.map(([href, label]) => <AnimatedSidebarItem key={href} icon={<Settings2 size={17} />} active={path === href || path === "/sample" && href === "/sample/chat"} onClick={() => choose(href)}>{label}</AnimatedSidebarItem>)}</AnimatedSidebarGroup> : tools ? <><AnimatedSidebarGroup label={t("工具", "Tools")}><AnimatedSidebarItem icon={<Bot size={17} />} active={path === "/components/tools"} onClick={() => choose("/components/tools")}>{t("所有工具", "All tools")}</AnimatedSidebarItem>{toolCategories.map((category) => <AnimatedSidebarGroup key={category} label={en ? ({ web: "Web", browser: "Browser", edit: "File editing", file: "File reading", search: "Project search", terminal: "Terminal", tasks: "Tasks", question: "Questions", other: "Other" }[category] ?? category) : toolGroupNames[category] ?? category} collapsible defaultOpen={path.startsWith("/components/tools/") && toolDefinitions.some((item) => item.id === path.split("/").at(-1) && item.presentation?.kind === category)} className="site-tool-category">{toolDefinitions.filter((item) => (item.presentation?.kind ?? "other") === category).map((item) => <AnimatedSidebarItem key={item.id} icon={<ToolGlyph name={item.presentation?.icon} />} active={path === `/components/tools/${item.id}`} onClick={() => choose(`/components/tools/${item.id}`)}>{toolTitle(item, locale)}</AnimatedSidebarItem>)}</AnimatedSidebarGroup>)}</AnimatedSidebarGroup></> : <>{(["基础", "组合", "Agent"] as const).map((category) => { const Glyph = category === "基础" ? Blocks : category === "组合" ? LayoutGrid : Bot; return <AnimatedSidebarGroup key={category} label={category === "基础" ? t("基础组件", "Primitives") : category === "组合" ? t("组合组件", "Compositions") : t("Agent 组件", "Agent components")}>{catalog.filter((item) => item.category === category).map((item) => <AnimatedSidebarItem key={item.id} icon={<Glyph size={17} />} active={path === `/components/${item.id}`} onClick={() => choose(`/components/${item.id}`)}>{en ? names[item.id] ?? item.name : item.name}</AnimatedSidebarItem>)}</AnimatedSidebarGroup>; })}</>}</AnimatedSidebarContent></AnimatedSidebar></AnimatedSidebarProvider></div>;
}
function App() {
  const [appearance, setAppearance] = useState<Appearance>(() => {
    try { return resolveAppearance(JSON.parse(localStorage.getItem("packages/ui-appearance") || "{}")); }
    catch { return { ...appearancePresets.yomni }; }
  });
  useEffect(() => { try { localStorage.setItem("packages/ui-appearance", JSON.stringify(appearance)); } catch { /* Storage can be unavailable in private contexts. */ } }, [appearance]);
  const [path, setPath] = useState(route);
  const [theme, setTheme] = useState<Theme>(() => { try { const value = localStorage.getItem("packages/ui-mode"); return value === "dark" || value === "system" ? value : "light"; } catch { return "light"; } });
  const density = appearance.density;
  const setDensity = (density: Density) => setAppearance(current => ({ ...current, density }));
  const [accent, setAccent] = useState(() => { try { const value = localStorage.getItem("packages/ui-accent"); return value && /^#[0-9a-f]{6}$/i.test(value) ? value : "#ef6624"; } catch { return "#ef6624"; } });
  useEffect(() => { try { localStorage.setItem("packages/ui-mode", theme); localStorage.setItem("packages/ui-accent", accent); } catch {} }, [theme, accent]);
  const [locale, setLocale] = useState<Locale>("zh-CN");
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const [customize, setCustomize] = useState(false);
  const [sampleCode, setSampleCode] = useState(false);
  const [modelEditorCode, setModelEditorCode] = useState(false);
  const [pluginDetailCode, setPluginDetailCode] = useState(false);
  const [pluginTrustCode, setPluginTrustCode] = useState(false);
  const [panelVariant, setPanelVariant] = useState<"card" | "preferences">("card");
  const [tabsVariant, setTabsVariant] = useState<"pill" | "segment" | "underline">("segment");
  const [buttonVariant, setButtonVariant] = useState<"default" | "primary" | "quiet">("default");
  const [systemDark, setSystemDark] = useState(false);
  const [copied, setCopied] = useState(false);
  const en = locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  useEffect(() => { const update = () => { setPath(route()); setSampleCode(false); }; window.addEventListener("hashchange", update); return () => window.removeEventListener("hashchange", update); }, []);
  useEffect(() => { const media = window.matchMedia("(prefers-color-scheme: dark)"); const update = () => setSystemDark(media.matches); update(); media.addEventListener("change", update); return () => media.removeEventListener("change", update); }, []);
  const dark = theme === "dark" || theme === "system" && systemDark;
  const selected = catalog.find((item) => path === `/components/${item.id}`);
  const sample = path === "/sample" || path === "/sample/chat" || path === "/sample/settings" || path === "/sample/proxy-search" || path === "/sample/general" || path === "/sample/theme" || path === "/sample/terminal" || path === "/sample/browser" || path === "/sample/plugins" || path === "/sample/models" || path === "/sample/usage";
  const workspaceSample = path === "/sample/settings";
  const generalSample = path === "/sample/general";
  const themeSample = path === "/sample/theme";
  const terminalSample = path === "/sample/terminal";
  const browserSample = path === "/sample/browser";
  const pluginSample = path === "/sample/plugins";
  const modelSample = path === "/sample/models";
  const usageSample = path === "/sample/usage";
  const chatSample = path === "/sample" || path === "/sample/chat";
  useEffect(() => { setPanelVariant(themeSample ? "preferences" : "card"); }, [themeSample]);
  const nav = (href: string, name: string) => {
    const active = path === href || (href === "/sample" && path.startsWith("/sample/")) || (href === "/components" && path.startsWith("/components/") && !path.startsWith("/components/tools")) || (href === "/components/tools" && path.startsWith("/components/tools/"));
    return <a className={active ? "site-link active" : "site-link"} href={`#${href}`}>{name}</a>;
  };
  async function copyTheme() { try { await navigator.clipboard.writeText(`.yomni-scope {\n  --yomni-accent: ${accent};\n}`); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { setCopied(false); } }
  const sampleTitle = chatSample ? t("主界面", "Chat app") : generalSample ? t("通用设置", "General settings") : pluginSample ? t("插件", "Plugins") : modelSample ? t("模型", "Models") : usageSample ? t("用量统计", "Usage statistics") : browserSample ? t("浏览器设置", "Browser settings") : terminalSample ? t("终端设置", "Terminal settings") : themeSample ? t("主题设置", "Theme settings") : t("代理和搜索引擎", "Proxy and search engines");
  const sampleCodeText = chatSample ? chatSource : generalSample ? generalSource : pluginSample ? pluginSource : modelSample ? modelSource : usageSample ? usageSource : browserSample ? browserSource : terminalSample ? terminalSource : themeSample ? themeSource : sampleSource;
  const sampleCodeLabel = chatSample ? "ChatAppSample.tsx" : generalSample ? "GeneralSample.tsx" : pluginSample ? "PluginSample.tsx" : modelSample ? "ModelSample.tsx" : usageSample ? "UsageSample.tsx" : browserSample ? "BrowserSample.tsx" : terminalSample ? "TerminalSample.tsx" : themeSample ? "ThemeSample.tsx" : "Sample.tsx";
  const samplePreview = chatSample ? <div className="sample-surface"><ChatAppSample locale={locale} /></div> : generalSample ? <GeneralSample locale={locale} /> : pluginSample ? <PluginSample locale={locale} /> : modelSample ? <ModelSample locale={locale} /> : usageSample ? <UsageSample locale={locale} /> : browserSample ? <BrowserSample locale={locale} /> : terminalSample ? <TerminalSample locale={locale} /> : themeSample ? <ThemeSample locale={locale} theme={theme} onThemeChange={setTheme} panelVariant={panelVariant} tabsVariant={tabsVariant} density={density} onDensityChange={setDensity} accent={accent} onAccentChange={setAccent} /> : <Sample locale={locale} panelVariant={panelVariant} buttonVariant={buttonVariant} />;
  return <UiProvider accent={accent} onThemeConfigurationChange={configuration => { setTheme(configuration.mode); setAccent(configuration.accent); setAppearance(configuration.appearance); }} appearance={appearance} onAppearanceChange={setAppearance} theme={theme} density={density} locale={locale} style={{ "--yomni-accent": accent } as CSSProperties} className="site-root">
    <header className="site-top"><a className="site-logo" href="#/components">Yomni <span>UI</span></a><nav aria-label={t("主导航", "Main navigation")}>{nav("/components", "Components")}{nav("/components/tools", "Tools")}{nav("/sample", "Sample")}</nav><div className="site-preferences">
      <Tabs variant="segment" value={theme} onValueChange={(value) => setTheme(value as Theme)} className="site-header-tabs"><TabsList aria-label={t("外观模式", "Appearance mode")}>{([["light", Sun, t("浅色", "Light")], ["dark", Moon, t("深色", "Dark")], ["system", Monitor, t("跟随系统", "System")]] as const).map(([mode, Icon, label]) => <TabsTrigger key={mode} value={mode} aria-label={label}><Icon size={15} aria-hidden="true" /></TabsTrigger>)}</TabsList></Tabs>
      <Tabs variant="segment" value={locale} onValueChange={(value) => setLocale(value as Locale)} className="site-header-tabs site-header-language"><TabsList aria-label={t("语言", "Language")}><TabsTrigger value="zh-CN">中文</TabsTrigger><TabsTrigger value="en">EN</TabsTrigger></TabsList></Tabs>
      <button type="button" className="site-customize-trigger" title={t("自定义", "Customize")} aria-label={t("自定义", "Customize")} aria-expanded={customize} onClick={() => setCustomize(true)}><Palette size={16} /></button>
    </div></header>
    <div className="site-components"><SiteCatalog sample={sample} path={path} locale={locale} />
      <main className={sample ? workspaceSample ? "site-component-main site-sample site-workspace-sample" : "site-component-main site-sample" : "site-component-main"}>{sample ? workspaceSample ? <SettingsWorkspaceSample locale={locale} theme={theme} onThemeChange={setTheme} density={density} onDensityChange={setDensity} accent={accent} onAccentChange={setAccent} /> : <><div className="site-page-intro"><span>SAMPLE</span><h1>{sampleTitle}</h1><p>{t("用 UI 标准组件组合出的完整页面。这里的数据只用于预览。", "A complete page composed from standard UI components. Preview data only.")}</p></div>{modelSample ? <><SampleInspect key="model-list" locale={locale} dark={dark} source={modelSource.slice(modelSource.indexOf("export default function ModelSample"))} sourceLabel="ModelSample.tsx" preview={<ModelSample locale={locale} view="list" />} code={sampleCode} onCodeChange={setSampleCode} showcaseTitle={t("模型列表", "Model list")} /><SampleInspect key="model-editor" locale={locale} dark={dark} source={modelSource.slice(0, modelSource.indexOf("export default function ModelSample"))} sourceLabel="ModelSample.tsx" preview={<ModelSample locale={locale} view="editor" />} code={modelEditorCode} onCodeChange={setModelEditorCode} showcaseTitle={t("AI 服务编辑器", "AI service editor")} /></> : pluginSample ? <><SampleInspect key="plugin-list" locale={locale} dark={dark} source={pluginSource} sourceLabel="PluginSample.tsx" preview={<PluginSample locale={locale} view="list" />} code={sampleCode} onCodeChange={setSampleCode} showcaseTitle={t("插件列表", "Plugin list")} /><SampleInspect key="plugin-detail" locale={locale} dark={dark} source={pluginDetailSource} sourceLabel="PluginDetailSample.tsx" preview={<PluginDetailSample locale={locale} />} code={pluginDetailCode} onCodeChange={setPluginDetailCode} showcaseTitle={t("插件详情", "Plugin detail")} /><SampleInspect key="plugin-trust" locale={locale} dark={dark} source={pluginTrustSource} sourceLabel="PluginTrustSample.tsx" preview={<div className="sample-surface"><PluginTrustSample locale={locale} inline /></div>} code={pluginTrustCode} onCodeChange={setPluginTrustCode} showcaseTitle={t("启用插件确认", "Enable plugin confirmation")} /></> : <SampleInspect key={path} locale={locale} dark={dark} source={sampleCodeText} sourceLabel={sampleCodeLabel} preview={samplePreview} code={sampleCode} onCodeChange={setSampleCode} />}</> : path === "/components/tools" || path.startsWith("/components/tools/") ? <ToolsComponentsPage key={path} locale={locale} dark={dark} toolId={path.startsWith("/components/tools/") ? path.slice("/components/tools/".length) : undefined} /> : selected ? <ComponentPage key={selected.id} doc={selected} dark={dark} locale={locale} /> : <div className="site-page-intro"><span>COMPONENTS</span><h1>{t("从现有页面提取组件", "Components from existing pages")}</h1><p>{t("先调整标准组件，再到 Sample 页面看完整组合。", "Tune standard components, then inspect their composition on the Sample page.")}</p><a className="site-sample-link" href="#/sample">{t("查看 Sample 页面 →", "View the Sample page →")}</a></div>}</main>
    </div>
    {customize && <div className="site-drawer-layer"><button className="site-drawer-backdrop" type="button" aria-label={t("关闭自定义", "Close customization")} onClick={() => setCustomize(false)} /><aside className="site-drawer" role="dialog" aria-modal="true" aria-label={t("自定义", "Customize")}><header><strong>{t("自定义", "Customize")}</strong><button type="button" aria-label={t("关闭", "Close")} onClick={() => setCustomize(false)}><X size={17} /></button></header><div className="site-drawer-content"><section><h2>{t("主题色", "THEME")}</h2><div className="site-swatches">{colors.map((color) => <button type="button" key={color} className="site-swatch" style={{ background: color }} aria-label={`${t("主题色", "Theme color")} ${color}`} aria-pressed={accent === color} onClick={() => setAccent(color)}>{accent === color && <Check size={17} color="white" strokeWidth={3} />}</button>)}</div><button type="button" className="site-copy-theme" onClick={() => void copyTheme()}><Copy size={14} />{copied ? t("已复制", "Copied") : t("复制主题 CSS", "Copy theme CSS")}</button></section></div></aside></div>}
  </UiProvider>;
}
function ComponentPage({ doc, dark, locale }: { doc: ComponentDoc; dark: boolean; locale: Locale }) {
  const [source, setSource] = useState(false);
  const previewKey = `./components/previews/motion/${doc.id}.preview.tsx`;
  const sourceKey = demos[previewKey] ? previewKey : `./demos/${doc.id}.tsx`;
  const Demo = demos[sourceKey]?.default;
  const en = locale === "en";
  const english = descriptions[doc.id];
  const apiSections = doc.apiSections ?? compoundApiSections[doc.id];
  return <><div className="site-page-intro"><span>{doc.category.toUpperCase()} / COMPONENT</span><h1>{en ? names[doc.id] ?? doc.name : doc.name}</h1><p>{en ? english?.[0] ?? doc.summary : doc.summary}</p></div>
    <div className="site-component-playground"><SampleInspect locale={locale} dark={dark} source={sources[sourceKey] || ""} sourceLabel={sourceKey.split("/").at(-1) ?? `${doc.id}.tsx`} preview={<div className={doc.category === "基础" ? "site-component-preview-root site-preview-body-primitive" : "site-component-preview-root"}>{Demo && <Demo />}</div>} code={source} onCodeChange={setSource} /></div>
    <div className="site-detail"><div><h2>{en ? "Use" : "适用场景"}</h2><p>{en ? english?.[1] ?? doc.use : doc.use}</p></div><div><h2>{en ? "Avoid" : "避免"}</h2><p>{en ? english?.[2] ?? doc.avoid : doc.avoid}</p></div></div>
    {apiSections ? <div className="site-api-reference"><h2>API Reference</h2>{apiSections.map((section) => <details key={section.name} open><summary>{section.name}</summary><div className="site-api-table">{section.props.map((item) => <div className="site-api-row" key={item.name}><code>{item.name}</code><code>{item.type}</code><span>{en ? propDescriptions[item.name] ?? item.description : item.description}</span><code>{item.defaultValue ?? "—"}</code></div>)}</div></details>)}</div> : <div className="site-props"><h2>{en ? "Props" : "参数"}</h2>{doc.props.map((item) => <div key={item.name}><strong>{item.name}</strong><code>{item.type}</code><span>{en ? propDescriptions[item.name] ?? item.description : item.description}</span></div>)}</div>}</>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
