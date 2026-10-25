import { useEffect, useState } from "react";
import { Play, Search } from "@anypal/ui/icons";
import { AgentToolOutput, Button, Input, Select, ToolExecution, ToolExecutionChain, type Locale, type ToolExecutionState } from "@anypal/ui";
import { SampleInspect } from "./SampleInspect";
import { definitions, fixtures, groupNames, metricOf, targetOf, ToolGlyph, type Definition, type Fixture } from "./ToolGalleryData";
import "./tools-components.css";
import { PluginToolPreview, pluginRenderers, pluginRendererSource } from "./PluginToolPreview";

export const toolCategories = [...new Set(definitions.map((definition) => definition.presentation?.kind ?? "other"))];
export const toolTitle = (definition: Definition, locale: Locale) => locale === "en" ? definition.locales?.en?.title ?? definition.locales?.["en-US"]?.title ?? definition.title : definition.locales?.["zh-CN"]?.title ?? definition.title;

function ToolFixture({ definition, fixture, state, locale, version, expanded, onAction, onStateChange }: { definition: Definition; fixture: Fixture; state: ToolExecutionState; locale: Locale; version: number; expanded: boolean; onAction?: (action: string, value?: string) => void; onStateChange: (state: ToolExecutionState) => void }) {
  if (pluginRenderers[fixture.tool] && state !== "pending") return <div className="site-component-preview-root tools-fixture-preview"><ToolExecutionChain locale={locale === "en" ? "en" : "zh"}><PluginToolPreview key={`${fixture.id}-${version}`} fixture={fixture} state={state} title={toolTitle(definition, locale)} locale={locale === "en" ? "en" : "zh"} onStateChange={onStateChange} /></ToolExecutionChain></div>;
  return <div className="site-component-preview-root tools-fixture-preview"><ToolExecutionChain locale={locale === "en" ? "en" : "zh"}><ToolExecution key={`${fixture.id}-${version}`} name={fixture.tool} kind={definition.presentation?.kind} title={toolTitle(definition, locale)} target={targetOf(fixture, definition)} metric={metricOf(fixture, definition)} tone={definition.presentation?.tone} icon={<ToolGlyph name={definition.presentation?.icon} />} state={state} input={fixture.input} output={state === "failed" ? { error: "PREVIEW_TIMEOUT: 此处是模拟失败，实际操作未执行。" } : fixture.output} defaultOpen={expanded} locale={locale === "en" ? "en" : "zh"}>{state === "done" ? <><AgentToolOutput name={fixture.tool} input={fixture.input} kind={definition.presentation?.kind} value={fixture.output} locale={locale === "en" ? "en" : "zh"} />{fixture.images?.map((image, index) => <img className="tool-gallery-image" key={index} alt="工具截图" src={`data:${image.mimeType};base64,${image.data}`} />)}</> : undefined}</ToolExecution></ToolExecutionChain></div>;
}

const isInteractive = (fixture?: Fixture) => fixture?.tool === "ask_user_question" || fixture?.tool === "terminal_execute";

function sourceFor(definition: Definition, fixture: Fixture, locale: Locale) {
  if (pluginRendererSource[fixture.tool]) return pluginRendererSource[fixture.tool];
  return `import { AgentToolOutput, ToolExecution } from "@anypal/ui";\n\nconst input = ${JSON.stringify(fixture.input, null, 2)};\nconst output = ${JSON.stringify(fixture.output, null, 2)};\n\n<ToolExecution\n  name="${fixture.tool}"\n  title="${toolTitle(definition, locale)}"\n  state="done"\n  tone="${definition.presentation?.tone ?? "slate"}"\n  target="${targetOf(fixture, definition).replaceAll('"', '\\"')}"\n  input={input}\n  output={output}\n>\n  <AgentToolOutput name="${fixture.tool}" kind="${definition.presentation?.kind ?? "other"}" value={output} />\n</ToolExecution>`;
}

export function ToolPreviewPanel({ definition, locale, dark, standalone = false }: { definition: Definition; locale: Locale; dark: boolean; standalone?: boolean }) {
  const scenarios = fixtures.filter((item) => item.tool === definition.id);
  const [scenarioId, setScenarioId] = useState(scenarios[0]?.id ?? definition.id);
  const [state, setState] = useState<ToolExecutionState>(() => isInteractive(scenarios[0]) ? "running" : "done");
  const [seconds, setSeconds] = useState(5);
  const [playing, setPlaying] = useState(false);
  const [version, setVersion] = useState(0);
  const [code, setCode] = useState(false);
  const fixture = scenarios.find((item) => item.id === scenarioId) ?? scenarios[0];
  useEffect(() => { if (!playing || isInteractive(fixture)) return; const timer = window.setTimeout(() => { setState("done"); setPlaying(false); }, seconds * 1000); return () => window.clearTimeout(timer); }, [playing, seconds, version]);
  if (!fixture) return null;
  const toolbar = <div className="tools-preview-controls">
    {scenarios.length > 1 && <Select label="结果场景" value={scenarioId} onValueChange={(value) => { setScenarioId(value); const next = scenarios.find((item) => item.id === value); setState(isInteractive(next) ? "running" : "done"); setPlaying(false); setVersion((current) => current + 1); }} options={scenarios.map((item) => ({ value: item.id, label: item.id === definition.id ? (locale === "en" ? "Default" : "默认场景") : item.id }))} width="compact" />}
    <Select label="执行状态" value={state} onValueChange={(value) => { setPlaying(false); setState(value as ToolExecutionState); setVersion((current) => current + 1); }} options={[{ value: "pending", label: locale === "en" ? "Pending" : "等待执行" }, { value: "done", label: locale === "en" ? "Completed" : "已完成" }, { value: "running", label: locale === "en" ? "Running" : "持续等待" }, { value: "failed", label: locale === "en" ? "Failed" : "执行失败" }, { value: "interrupted", label: locale === "en" ? "Interrupted" : "已中断" }]} width="compact" />
    <Select label="等待时长" value={String(seconds)} onValueChange={(value) => setSeconds(Number(value))} options={[5, 10, 20].map((value) => ({ value: String(value), label: `${value} ${locale === "en" ? "sec" : "秒"}` }))} width="compact" />
    <Button variant="primary" size="small" onClick={() => { setCode(false); setState("running"); setPlaying(true); setVersion((current) => current + 1); }}><Play size={14} />{locale === "en" ? "Replay" : "重放过程"}</Button>
  </div>;
  return <div className="tools-preview-panel"><SampleInspect locale={locale} dark={dark} source={sourceFor(definition, fixture, locale)} sourceLabel={`${fixture.id}.tsx`} preview={<ToolFixture definition={definition} fixture={fixture} state={state} locale={locale} version={version} expanded onStateChange={(next) => { setPlaying(false); setState(next); }} onAction={() => { setPlaying(false); setState("done"); setVersion((current) => current + 1); }} />} code={code} onCodeChange={setCode} showcaseTitle={standalone ? undefined : <a href={`#/components/tools/${definition.id}`}>{toolTitle(definition, locale)} <small>{definition.id}</small></a>} toolbarExtras={toolbar} /></div>;
}

export default function ToolsComponentsPage({ locale, dark, toolId }: { locale: Locale; dark: boolean; toolId?: string }) {
  const [query, setQuery] = useState("");
  const chosen = toolId ? definitions.find((definition) => definition.id === toolId) : undefined;
  if (toolId && !chosen) return <div className="site-page-intro"><h1>Tool not found</h1></div>;
  if (chosen) return <div className="tools-components-page"><div className="site-page-intro"><span>TOOLS / {groupNames[chosen.presentation?.kind ?? ""] ?? chosen.presentation?.kind}</span><h1>{toolTitle(chosen, locale)}</h1><p>{chosen.id} · {locale === "en" ? chosen.description : chosen.locales?.["zh-CN"]?.description ?? chosen.description}</p><a className="site-sample-link" href="#/components/tools">{locale === "en" ? "← All tools" : "← 所有工具"}</a></div><ToolPreviewPanel key={chosen.id} definition={chosen} locale={locale} dark={dark} standalone /></div>;
  return <div className="tools-components-page"><div className="site-page-intro"><span>COMPONENTS / TOOLS</span><h1>{locale === "en" ? "Tools" : "工具执行展示"}</h1><p>{locale === "en" ? `${definitions.length} tools, ${fixtures.length} preview scenarios. Each tool has its own preview and inspector.` : `${definitions.length} 个工具、${fixtures.length} 种预览场景。每个工具都有独立的预览区和组件检查器。`}</p></div><div className="tools-overview-search"><Input label={locale === "en" ? "Search tools" : "搜索工具"} hideLabel value={query} onChange={setQuery} placeholder={locale === "en" ? "Search tools…" : "搜索工具名称或 ID…"} leftIcon={<Search size={15} />} /></div>{toolCategories.map((category) => { const items = definitions.filter((definition) => (definition.presentation?.kind ?? "other") === category && `${definition.id} ${definition.title} ${definition.locales?.["zh-CN"]?.title ?? ""}`.toLowerCase().includes(query.toLowerCase())); return items.length ? <section className="tools-category" key={category}><h2>{groupNames[category] ?? category}<small>{items.length}</small></h2>{items.map((definition) => <ToolPreviewPanel key={definition.id} definition={definition} locale={locale} dark={dark} />)}</section> : null; })}</div>;
}
