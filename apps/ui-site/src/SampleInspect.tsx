import { isValidElement, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "@yomni/ui/icons";
import { isImeComposing, type Locale } from "@yomni/ui";
import CodeView from "./CodeView";

// Site-only React DevTools bridge. Sample components need no inspection hooks.
type ComponentType = (Function & { displayName?: string }) | { displayName?: string; name?: string; render?: ComponentType; type?: ComponentType };
type Fiber = { type?: ComponentType | string; elementType?: ComponentType; memoizedProps?: Record<string, unknown>; stateNode?: Node; child?: Fiber | null; sibling?: Fiber | null; return?: Fiber | null; alternate?: Fiber | null; tag?: number };
type Renderer = { overrideProps?: (fiber: Fiber, path: string[], value: unknown) => void };
type Entry = { fiber: Fiber; name: string; element: HTMLElement | null; id: number; parent: number | null; depth: number };
type Overlay = { left: number; top: number; width: number; height: number; padding: string; font: string; color: string; name: string; selected: boolean };
const renderers = () => (window as Window & { __REACT_DEVTOOLS_GLOBAL_HOOK__?: { renderers?: Map<number, Renderer> } }).__REACT_DEVTOOLS_GLOBAL_HOOK__?.renderers;
function typeName(type: ComponentType | string | undefined): string | undefined {
  if (!type || typeof type === "string") return undefined;
  const wrapped = type as { render?: ComponentType; type?: ComponentType };
  return type.displayName || type.name || (wrapped.render && typeName(wrapped.render)) || (wrapped.type && typeName(wrapped.type));
}
const nameOf = (fiber: Fiber) => typeName(fiber.type) || typeName(fiber.elementType);
const isComponent = (fiber: Fiber) => Boolean(nameOf(fiber) && fiber.tag !== 5);
function host(fiber: Fiber): HTMLElement | null {
  if (fiber.stateNode instanceof HTMLElement) return fiber.stateNode;
  for (let child = fiber.child; child; child = child.sibling) { const found = host(child); if (found) return found; }
  return null;
}
function fiberAt(element: Element): Fiber | null {
  const key = Object.keys(element).find((item) => item.startsWith("__reactFiber$"));
  return key ? (element as unknown as Record<string, Fiber>)[key] : null;
}
function allComponents(canvas: HTMLElement): Entry[] {
  const first = canvas.querySelector(".sample-surface, .site-component-preview-root");
  const root = first && fiberAt(first);
  if (!root) return [];
  const result: Entry[] = [];
  const visit = (fiber: Fiber | null | undefined, parent: number | null, depth: number) => {
    if (!fiber) return;
    let currentParent = parent;
    let currentDepth = depth;
    if (isComponent(fiber)) {
      const id = result.length;
      result.push({ fiber, name: nameOf(fiber)!, element: host(fiber), id, parent, depth });
      currentParent = id;
      currentDepth++;
    }
    visit(fiber.child, currentParent, currentDepth);
    visit(fiber.sibling, parent, depth);
  };
  visit(root.child, null, 0);
  return result;
}
function inspectableJson(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  if (typeof value === "symbol" || typeof value === "bigint") return String(value);
  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[Circular]";
  if (value instanceof Element) return `<${value.tagName.toLowerCase()}>`;
  if (depth > 4) return "[Nested value]";
  seen.add(value);
  if (isValidElement(value)) {
    const type = typeof value.type === "string" ? value.type : typeName(value.type as ComponentType) ?? "Component";
    return { component: type, props: inspectableJson(value.props, depth + 1, seen) };
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => inspectableJson(item, depth + 1, seen));
  return Object.fromEntries(Object.entries(value).slice(0, 24).map(([key, item]) => [key, inspectableJson(item, depth + 1, seen)]));
}
function valueText(value: unknown) {
  if (typeof value === "string") return value;
  try { return JSON.stringify(inspectableJson(value), null, 2) ?? ""; } catch { return "[Unserializable]"; }
}
function hasRuntimeValue(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value === "function" || typeof value === "symbol") return true;
  if (!value || typeof value !== "object") return false;
  if (isValidElement(value) || value instanceof Element || seen.has(value)) return true;
  seen.add(value);
  return Object.values(value).some((item) => hasRuntimeValue(item, seen));
}
const selectOptions: Record<string, Record<string, readonly (string | number)[]>> = {
  Button: { variant: ["default", "primary", "secondary", "quiet", "ghost", "outline"], size: ["small", "default", "large", "icon"] },
  Tabs: { variant: ["pill", "segment", "underline", "quiet"] },
  SettingsPanel: { variant: ["card", "preferences"] },
  Form: { columns: [1, 2] },
  FormItem: { variant: ["stacked", "inline"], span: [1, "full"] },
  SettingsColumns: { columns: [1, 2] },
  Card: { variant: ["outlined", "ghost", "frame"] },
  CardGrid: { columns: [1, 2, 3] },
  ManageItem: { variant: ["card", "row"] },
  Select: { width: ["full", "compact"] },
};
function Property({ component, name, value, change }: { component: string; name: string; value: unknown; change: (value: unknown) => void }) {
  const [draft, setDraft] = useState(() => valueText(value));
  const [error, setError] = useState(false);
  const options = selectOptions[component]?.[name];
  if (options) return <label className="site-inspect-row"><code>{name}</code><select value={String(value)} onChange={(event) => { const next = options.find((option) => String(option) === event.target.value); if (next !== undefined) change(next); }}>{options.map((option) => <option key={option} value={String(option)}>{option}</option>)}</select></label>;
  if (typeof value === "boolean") return <label className="site-inspect-row"><code>{name}</code><input type="checkbox" checked={value} onChange={(event) => change(event.target.checked)} /></label>;
  if (typeof value === "function" || typeof value === "symbol" || value === undefined) return <div className="site-inspect-row"><code>{name}</code><span className="site-inspect-static">{typeof value}</span></div>;
  if (hasRuntimeValue(value)) return <div className="site-inspect-row site-inspect-row-structured"><code>{name}</code><pre>{valueText(value)}</pre></div>;
  const structured = value !== null && typeof value === "object";
  const commit = () => { try { change(structured ? JSON.parse(draft) : typeof value === "number" ? Number(draft) : draft); setError(false); } catch { setError(true); } };
  return <label className="site-inspect-row"><code>{name}</code>{structured ? <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} /> : <input type={typeof value === "number" ? "number" : "text"} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) event.currentTarget.blur(); }} />}{error && <small>Invalid JSON</small>}</label>;
}
function Highlight({ overlay }: { overlay: Overlay }) {
  return <div className={overlay.selected ? "site-inspect-highlight site-inspect-highlight-selected" : "site-inspect-highlight"} style={{ left: overlay.left, top: overlay.top, width: overlay.width, height: overlay.height }}><div className={overlay.top < 90 ? "site-inspect-tooltip site-inspect-tooltip-below" : "site-inspect-tooltip"}><strong>{overlay.name}</strong><span>{Math.round(overlay.width)} × {Math.round(overlay.height)} px</span><small>padding {overlay.padding} · font {overlay.font}</small></div></div>;
}

export function SampleInspect({ locale, dark, source, sourceLabel, preview, code, onCodeChange, showcaseTitle, toolbarExtras }: { locale: Locale; dark: boolean; source: string; sourceLabel: string; preview: ReactNode; code: boolean; onCodeChange: (code: boolean) => void; showcaseTitle?: ReactNode; toolbarExtras?: ReactNode }) {
  const en = locale === "en";
  const t = (zh: string, english: string) => en ? english : zh;
  const canvasRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [selected, setSelected] = useState<Entry | null>(null);
  const [hovered, setHovered] = useState<Entry | null>(null);
  const [selectedOverlay, setSelectedOverlay] = useState<Overlay | null>(null);
  const [hoverOverlay, setHoverOverlay] = useState<Overlay | null>(null);
  const [computed, setComputed] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const refresh = () => { if (canvasRef.current) { const next = allComponents(canvasRef.current); setEntries(next); setSelected((current) => current ? next.find((item) => item.fiber === current.fiber || item.fiber.alternate === current.fiber) ?? current : null); } };
  const fromTarget = (target: Element, parent = false) => {
    let element: Element | null = target;
    let fiber: Fiber | null = null;
    while (element && canvasRef.current?.contains(element)) { fiber = fiberAt(element); if (fiber) break; element = element.parentElement; }
    while (fiber && !isComponent(fiber)) fiber = fiber.return ?? null;
    if (parent) { do { fiber = fiber?.return ?? null; } while (fiber && !isComponent(fiber)); }
    if (!fiber) return null;
    return entries.find((entry) => entry.fiber === fiber || entry.fiber.alternate === fiber) ?? { fiber, name: nameOf(fiber) ?? "Component", element: host(fiber), id: -1, parent: null, depth: 0 };
  };
  const pick = (event: MouseEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const found = fromTarget(event.target as Element, event.shiftKey);
    if (!found) return;
    event.preventDefault(); event.stopPropagation();
    setSelected(found);
  };
  useEffect(() => {
    if (!selected || selected.id < 0) return;
    setCollapsed((current) => {
      const next = new Set(current);
      let parent = selected.parent;
      while (parent !== null) { next.delete(parent); parent = entries[parent]?.parent ?? null; }
      return next.size === current.size ? current : next;
    });
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-entry-id="${selected.id}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [selected, entries]);
  useLayoutEffect(() => {
    if (!enabled || code) { setSelectedOverlay(null); setHoverOverlay(null); return; }
    const measure = (entry: Entry | null, active: boolean): Overlay | null => {
      const element = entry?.element;
      if (!element?.isConnected) return null;
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (active) setComputed(Object.fromEntries(["display", "font-family", "font-size", "font-weight", "line-height", "color", "background-color", "width", "height", "padding", "margin", "gap", "border-radius"].map((key) => [key, style.getPropertyValue(key).trim()])));
      return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, padding: style.padding, font: style.fontSize, color: style.color, name: entry?.name ?? "", selected: active };
    };
    const update = () => { setSelectedOverlay(measure(selected, true)); setHoverOverlay(hovered?.fiber === selected?.fiber ? null : measure(hovered, false)); };
    const observer = new ResizeObserver(update);
    if (selected?.element) observer.observe(selected.element);
    if (hovered?.element && hovered.element !== selected?.element) observer.observe(hovered.element);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [enabled, code, selected, hovered]);
  const change = (key: string, value: unknown) => {
    const renderer = [...(renderers()?.values() ?? [])].find((item) => item.overrideProps);
    if (!selected || !renderer?.overrideProps) { setError(t("当前 React 渲染器不支持修改属性。", "This React renderer cannot override props.")); return; }
    renderer.overrideProps(selected.fiber, [key], value);
    setError("");
    requestAnimationFrame(() => {
      refresh();
      setSelected((current) => current ? { ...current, fiber: current.fiber.alternate ?? current.fiber } : null);
    });
  };
  const props = selected?.fiber.memoizedProps ?? {};
  const visible = entries.filter((entry) => { let parent = entry.parent; while (parent !== null) { if (collapsed.has(parent)) return false; parent = entries[parent]?.parent ?? null; } return true; });
  return <section className={showcaseTitle ? "site-sample-showcase" : "site-sample-inspect"}>{showcaseTitle && <h2>{showcaseTitle}</h2>}<div className="site-sample-workspace"><div className="site-sample-canvas-frame"><div className="site-sample-actions"><button type="button" aria-pressed={!code} onClick={() => onCodeChange(false)}>{t("预览", "Preview")}</button><button type="button" aria-pressed={code} onClick={() => onCodeChange(true)}>{t("源码", "Source")}</button><span className="site-sample-actions-spacer" />{toolbarExtras}<button type="button" className="site-inspect-toggle" aria-pressed={enabled} onClick={() => { setEnabled(!enabled); onCodeChange(false); requestAnimationFrame(refresh); }}>{t("检查组件", "Inspect")}</button><button type="button" className="site-inspect-reset" title={t("刷新组件树", "Refresh component tree")} onClick={refresh}><RotateCcw size={14} /></button></div>
    <div ref={canvasRef} className={enabled && !code ? "site-sample-canvas site-inspect-canvas" : "site-sample-canvas"} onClickCapture={pick} onMouseMoveCapture={(event) => { if (enabled && !code) { const next = fromTarget(event.target as Element); setHovered((current) => current?.fiber === next?.fiber ? current : next); } }} onMouseLeave={() => setHovered(null)}>{code ? <CodeView code={source} dark={dark} label={sourceLabel} locale={locale} /> : preview}</div></div><aside className="site-sample-inspector"><h2>{t("组件检查器", "Component inspector")}</h2><p>{t("点击预览或组件树选择组件；悬停查看边界，Shift 点击选择父组件。", "Click the preview or tree to select; hover to inspect bounds, Shift-click for the parent.")}</p>
      {error && <p role="alert">{error}</p>}
      <div ref={treeRef} className="site-inspect-list" role="tree" aria-label={t("组件树", "Component tree")}>{visible.map((entry) => { const children = entries.some((item) => item.parent === entry.id); return <div className="site-inspect-tree-row" role="treeitem" data-entry-id={entry.id} aria-level={entry.depth + 1} aria-expanded={children ? !collapsed.has(entry.id) : undefined} aria-selected={selected?.fiber === entry.fiber} key={entry.id} style={{ paddingLeft: Math.min(entry.depth, 12) * 12 }} onMouseEnter={() => enabled && setHovered(entry)} onMouseLeave={() => setHovered(null)}><button type="button" className="site-inspect-tree-toggle" aria-label={collapsed.has(entry.id) ? t("展开", "Expand") : t("折叠", "Collapse")} disabled={!children} onClick={() => setCollapsed((current) => { const next = new Set(current); if (next.has(entry.id)) next.delete(entry.id); else next.add(entry.id); return next; })}>{children ? collapsed.has(entry.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} /> : null}</button><button type="button" onClick={() => { setSelected(entry); entry.element?.scrollIntoView({ block: "center", behavior: "smooth" }); }}><strong>{entry.name}</strong><span>{entry.element?.textContent?.trim().slice(0, 30) || "—"}</span></button></div>; })}</div>
      {selected && <div className="site-inspect-properties"><h3>{selected.name}</h3><div className="site-inspect-property-table">{Object.entries(props).filter(([key]) => key !== "children" && key !== "ref").map(([key, value]) => <Property key={selected.name + entries.indexOf(selected) + key + valueText(value)} component={selected.name} name={key} value={value} change={(next) => change(key, next)} />)}</div><h3>{t("计算样式", "Computed styles")}</h3><div className="site-inspect-property-table">{Object.entries(computed).map(([key, value]) => <div className="site-inspect-row" key={key}><code>{key}</code><span className="site-inspect-static">{value}</span></div>)}</div><p>{t("属性修改仅作用于当前预览实例，页面刷新后恢复。", "Edits affect this preview instance and reset on refresh.")}</p></div>}
    </aside>{enabled && !code && selectedOverlay && <Highlight overlay={selectedOverlay} />}{enabled && !code && hoverOverlay && <Highlight overlay={hoverOverlay} />}</div></section>;
}
