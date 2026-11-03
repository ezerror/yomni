import { ProcessPreview } from "./ProcessPreview";
import { previewServiceTransport } from "../../../../tools/test-fixtures/preview-service-transport";
import { ApplicationPlatformProvider } from "@anypal/plugin-sdk/application-react-context";
import type { ApplicationPlatform } from "@anypal/contracts/platform-window";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Play,
  Search,
  LayoutGrid,
  AlignJustify,
  Sparkles,
  MessageSquare,
} from "@anypal/ui/icons";
import "../../../../plugins/workbench/src/frontend/i18n";
import "../../../../plugins/workbench/src/frontend/styles.css";
import "@anypal/ui-runtime/styles.css";
import { ToolTimeline } from "../../../../plugins/conversation-views/ui/features/chat/ToolTimeline";
import { ToolIcon } from "../../../../plugins/conversation-views/ui/features/chat/ToolIcon";
import { PluginView } from "@anypal/ui-runtime";
import { MessageView } from "../../../../plugins/conversation-views/ui/features/chat/MessageView";
import {
  localizeMetadata,
  type ToolDefinition,
  type ChatMessage,
  type PluginUiView,
} from "@anypal/contracts";
import data from "./.generated/fixtures.json";
import "./gallery.css";
const definitions = data.definitions as ToolDefinition[];
type Fixture = {
  id: string;
  tool: string;
  input: unknown;
  output: unknown;
  view?: PluginUiView;
  pendingView?: PluginUiView;
  images?: ChatMessage["images"];
};
const fixtures = data.fixtures as Fixture[];
function Gallery() {
  const [filter, setFilter] = useState("");
  const [category, setCategory] = useState("all");
  const [state, setState] = useState("done");
  const [expanded, setExpanded] = useState(true);
  const [version, setVersion] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState("tools");
  const [seconds, setSeconds] = useState(5);
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => {
      setState("done");
      setPlaying(false);
    }, seconds * 1000);
    return () => clearTimeout(timer);
  }, [playing, version, seconds]);
  const groups = [...new Set(definitions.map((d) => d.presentation!.kind))];
  const names: Record<string, string> = {
    all: "全部工具",
    web: "网络搜索",
    browser: "浏览器",
    file: "文件读取",
    edit: "文件编辑",
    search: "项目搜索",
    terminal: "终端",
    tasks: "任务清单",
    question: "用户交互",
  };
  const visible = fixtures.filter((f) => {
    const def = definitions.find((d) => d.id === f.tool)!;
    return (
      (category === "all" || def.presentation?.kind === category) &&
      `${f.id} ${def.title} ${localizeMetadata(def, "zh-CN").title}`
        .toLowerCase()
        .includes(filter.toLowerCase())
    );
  });
  function play() {
    setState("running");
    setVersion((v) => v + 1);
    setPlaying(true);
  }
  return (
    <div className="gallery-shell">
      <aside className="gallery-sidebar">
        <div className="gallery-brand">
          <span>
            <Sparkles size={20} />
          </span>
          <div>
            PAL<small>INTERFACE LAB</small>
          </div>
        </div>
        <div className="gallery-nav-label">预览空间</div>
        <button
          className={tab === "tools" ? "active" : ""}
          onClick={() => setTab("tools")}
        >
          <LayoutGrid size={15} />
          工具展示<span>{definitions.length}</span>
        </button>
        <button
          className={tab === "messages" ? "active" : ""}
          onClick={() => setTab("messages")}
        >
          <MessageSquare size={15} />
          对话排版
        </button>
        <div className="gallery-nav-label">工具分类</div>
        {["all", ...groups].map((group) => (
          <button
            key={group}
            className={category === group && tab === "tools" ? "selected" : ""}
            onClick={() => {
              setCategory(group);
              setTab("tools");
            }}
          >
            <span className={`category-dot ${group}`} />
            {names[group]}
            <span>
              {group === "all"
                ? fixtures.length
                : fixtures.filter(
                    (f) =>
                      definitions.find((d) => d.id === f.tool)?.presentation
                        ?.kind === group,
                  ).length}
            </span>
          </button>
        ))}
        <div className="gallery-note">
          独立开发预览
          <br />
          仅使用模拟数据，不执行工具。
        </div>
      </aside>
      <main className="gallery-main">
        <header className="gallery-header">
          <span>设计预览 / {tab === "tools" ? "工具体验" : "阅读体验"}</span>
          <small>复用生产组件 · LOCAL PREVIEW</small>
        </header>
        <div className="gallery-content">
          <div className="gallery-intro">
            <div>
              <span className="gallery-eyebrow">CRAFTED FOR CLARITY</span>
              <h1>
                {tab === "tools"
                  ? "让每一步，都清晰可见。"
                  : "让内容，更容易阅读。"}
              </h1>
              <p>
                {tab === "tools"
                  ? `${definitions.length} 个工具 · ${fixtures.length} 种结果场景。查看摘要、展开细节，或重放一次执行过程。`
                  : "标题、正文、表格与代码，在同一套设计语言中各司其职。"}
              </p>
            </div>
            <span className="gallery-intro-icon">
              <Sparkles size={28} />
            </span>
          </div>
          {tab === "tools" ? (
            <>
              <div className="gallery-toolbar">
                <label className="gallery-search">
                  <Search size={14} />
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="搜索工具名称…"
                  />
                </label>
                <div className="gallery-mode">
                  <button
                    aria-label="展开卡片"
                    className={expanded ? "active" : ""}
                    onClick={() => {
                      setExpanded(true);
                      setVersion((v) => v + 1);
                    }}
                  >
                    <LayoutGrid size={15} />
                  </button>
                  <button
                    aria-label="折叠摘要"
                    className={!expanded ? "active" : ""}
                    onClick={() => {
                      setExpanded(false);
                      setVersion((v) => v + 1);
                    }}
                  >
                    <AlignJustify size={15} />
                  </button>
                </div>
                <select
                  aria-label="工具状态"
                  value={state}
                  onChange={(e) => {
                    setPlaying(false);
                    setState(e.target.value);
                    setVersion((v) => v + 1);
                  }}
                >
                  <option value="done">已完成</option>
                  <option value="running">持续等待</option>
                  <option value="failed">执行失败</option>
                  <option value="interrupted">已中断</option>
                </select>
                <select
                  aria-label="模拟等待时长"
                  value={seconds}
                  onChange={(e) => setSeconds(Number(e.target.value))}
                >
                  <option value={5}>5 秒</option>
                  <option value={10}>10 秒</option>
                  <option value={20}>20 秒</option>
                </select>
                <button className="gallery-play" onClick={play}>
                  <Play size={13} />
                  {playing ? "重新播放" : "重放过程"}
                </button>
              </div>
              <p className="gallery-status" role="status">
                {playing
                  ? `模拟执行中，${seconds} 秒后显示结果；动效和计时使用真实组件。`
                  : state === "running"
                    ? "持续等待模式：可以观察阻塞工具的动效，手动切换状态结束。"
                    : "点击摘要可单独展开。交互按钮仅改变本预览中的模拟状态。"}
              </p>
              <div
                className={`gallery-grid ${expanded ? "cards" : "summaries"}`}
              >
                {visible.map((f) => (
                  <FixtureCard
                    key={`${f.id}-${version}`}
                    fixture={f}
                    state={state}
                    expanded={expanded}
                  />
                ))}
              </div>
            </>
          ) : (
            <>
              <ProcessPreview />
              <div className="gallery-message">
                <MessageView
                  message={
                    {
                      id: "demo",
                      role: "assistant",
                      content: data.markdown,
                      createdAt: new Date().toISOString(),
                    } as ChatMessage
                  }
                />
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
function FixtureCard({
  fixture: f,
  state,
  expanded,
}: {
  fixture: Fixture;
  state: string;
  expanded: boolean;
}) {
  const [answered, setAnswered] = useState(false);
  const completed = state === "done" || answered;
  const call = { id: f.id, name: f.tool, input: f.input };
  const message = {
    ...(f.images ? { images: f.images } : {}),
    id: `result-${f.id}`,
    role: "tool",
    toolCallId: f.id,
    content: JSON.stringify(
      state === "failed"
        ? { error: "PREVIEW_TIMEOUT: 此处是模拟失败，实际操作未执行。" }
        : f.output,
    ),
  } as ChatMessage;
  const view = completed
    ? f.view
    : state === "running"
      ? f.pendingView
      : undefined;
  const def = definitions.find((d) => d.id === f.tool)!;
  return (
    <section className="gallery-fixture" data-tool={f.id}>
      <div className="gallery-fixture-label">
        <ToolIcon name={def.presentation?.icon} />
        <span>{f.id}</span>
      </div>
      <ToolTimeline
        calls={[call]}
        definitions={definitions}
        running={state === "running" && !answered}
        initiallyExpanded={expanded}
        {...(completed || state === "failed"
          ? { results: new Map([[f.id, message]]) }
          : {})}
        renderResult={(_call, fallback) =>
          view ? (
            <div
              className={`plugin-tool-result${view.scroll ? " plugin-tool-scroll" : ""}`}
            >
              {view.header !== false && (
                <header>
                  <strong>{view.title}</strong>
                  {view.badge && <small>{view.badge}</small>}
                </header>
              )}
              <PluginView
                nodes={view.children}
                busy={false}
                act={async () => {
                  setAnswered(true);
                  return true;
                }}
              />
            </div>
          ) : (
            fallback
          )
        }
      />
    </section>
  );
}
const transport = previewServiceTransport(({ alias, method }) => {
  if (alias === "pluginCatalog" && method === "list") return { plugins: [] };
  if (
    alias === "pluginCatalog" &&
    ["ui", "commands", "settings", "translations"].includes(method)
  )
    return [];
  if (alias === "linkPreview" && method === "get") return null;
  throw new Error(`Preview fixture does not provide ${alias}.${method}`);
});
const platform = { services: transport } as ApplicationPlatform;
Object.assign(globalThis, { palPlatform: platform });
createRoot(document.getElementById("root")!).render(
  <ApplicationPlatformProvider platform={platform}>
    <Gallery />
  </ApplicationPlatformProvider>,
);
