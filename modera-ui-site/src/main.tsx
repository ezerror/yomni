import {
  StrictMode,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUpRight,
  ArrowRight,
  Check,
  Command,
  Menu as MenuIcon,
  Search,
  X,
  Layers,
  MoveUpRight,
  BookOpen,
} from "lucide-react";
import {
  UiProvider,
  Button,
  IconButton,
  Select,
  Switch,
  Badge,
  type Theme,
  type Density,
  type MotionPreference,
} from "@modera/ui";
import { CodeBlock } from "@modera/ui/agent";
import { catalog, type ComponentDoc } from "@modera/ui/catalog";
import guides from "virtual:modera-ui-guides";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import SearchRecipe from "./demos/search-recipe";
import "@modera/ui/styles.css";
import "./site.css";

const demos = import.meta.glob<{ default: ComponentType }>("./demos/*.tsx", {
  eager: true,
});
const sources = import.meta.glob<string>("./demos/*.tsx", {
  eager: true,
  query: "?raw",
  import: "default",
});
const guideNames: Record<string, string> = {
  design: "设计语言",
  architecture: "架构与边界",
  contributing: "开发与验收",
  "component-template": "新组件模板",
};
const categories = ["基础", "设置", "Agent"] as const;
function routeFromHash() {
  return decodeURIComponent(location.hash.slice(1) || "/");
}
function preferences() {
  try {
    return JSON.parse(
      localStorage.getItem("modera-ui-site-preferences") || "{}",
    );
  } catch {
    return {};
  }
}
function App() {
  const [route, setRoute] = useState(routeFromHash),
    [query, setQuery] = useState(""),
    [mobile, setMobile] = useState(false);
  const [theme, setTheme] = useState<Theme>(() =>
    ["light", "dark", "system"].includes(preferences().theme)
      ? preferences().theme
      : "light",
  );
  const [density, setDensity] = useState<Density>(() =>
    preferences().density === "compact" ? "compact" : "comfortable",
  );
  const [motion, setMotion] = useState<MotionPreference>(() =>
    preferences().motion === "reduced" ? "reduced" : "system",
  );
  useEffect(() => {
    const change = () => {
      setRoute(routeFromHash());
      setMobile(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    localStorage.setItem(
      "modera-ui-site-preferences",
      JSON.stringify({ theme, density, motion }),
    );
  }, [theme, density, motion]);
  const selected = catalog.find((c) => route === `/components/${c.id}`);
  const guide = route.startsWith("/guides/") ? route.split("/")[2] : undefined;
  const results = useMemo(
    () =>
      catalog.filter((c) =>
        `${c.name} ${c.summary} ${c.category}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
    [query],
  );
  const navLink = (path: string, label: string, extra?: string) => (
    <a
      href={`#${path}`}
      className={route === path ? "site-nav-link is-active" : "site-nav-link"}
      aria-current={route === path ? "page" : undefined}
    >
      {label}
      {extra && <span>{extra}</span>}
    </a>
  );
  return (
    <UiProvider
      theme={theme}
      density={density}
      motion={motion}
      className="site-root"
    >
      <a
        className="skip-link"
        href="#site-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("site-main")?.focus();
        }}
      >
        跳至内容
      </a>
      <header className="site-header">
        <div className="site-brand">
          <span className="brand-mark">m</span>
          <a href="#/">
            modera<span> / ui</span>
          </a>
          <span className="site-version">0.1</span>
        </div>
        <div className="site-header-tools">
          <span className="site-local">本地预览</span>
          <Select
            label="站点主题"
            value={theme}
            onValueChange={(v) => setTheme(v as Theme)}
            options={[
              { value: "light", label: "浅色" },
              { value: "dark", label: "深色" },
              { value: "system", label: "跟随系统" },
            ]}
          />
          <span className="site-mobile-toggle">
            <IconButton
              aria-label={mobile ? "收起导航" : "打开导航"}
              variant="ghost"
              onClick={() => setMobile(!mobile)}
            >
              {mobile ? <X size={18} /> : <MenuIcon size={18} />}
            </IconButton>
          </span>
        </div>
      </header>
      <div className="site-layout">
        <aside
          className={`site-sidebar ${mobile ? "site-sidebar-open" : ""}`}
          aria-label="文档导航"
        >
          <div className="site-search">
            <Search size={15} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="查找组件…"
              aria-label="查找组件"
            />
            {query && (
              <button aria-label="清除搜索" onClick={() => setQuery("")}>
                <X size={13} />
              </button>
            )}
          </div>
          <nav>
            {!query && (
              <>
                <div className="site-nav-group">
                  <span className="site-nav-heading">开始</span>
                  {navLink("/", "概览")}
                  {navLink("/installation", "安装与使用")}
                  {Object.entries(guideNames).map(([key, name]) => (
                    <div key={key}>{navLink(`/guides/${key}`, name)}</div>
                  ))}
                </div>
                <div className="site-nav-group">
                  <span className="site-nav-heading">组合示例</span>
                  {navLink("/recipes/search", "搜索与网络", "01")}
                </div>
              </>
            )}
            {categories.map((category) => (
              <div className="site-nav-group" key={category}>
                <span className="site-nav-heading">
                  {category === "基础"
                    ? "基础组件"
                    : category === "设置"
                      ? "设置模式"
                      : "Agent 组件"}
                </span>
                {results
                  .filter((c) => c.category === category)
                  .map((c) => (
                    <div key={c.id}>
                      {navLink(`/components/${c.id}`, c.name)}
                    </div>
                  ))}
              </div>
            ))}
            {query && !results.length && (
              <p className="mu-hint">没有匹配的组件。</p>
            )}
          </nav>
          <div className="site-sidebar-foot">
            Designed for work.
            <br />
            Built to feel right.
          </div>
        </aside>
        <main tabIndex={-1} id="site-main" className="site-main">
          <div className="site-content">
            {selected ? (
              <ComponentPage key={selected.id} doc={selected} />
            ) : guide && guide in guides ? (
              <GuidePage
                title={guideNames[guide] || guide}
                content={guides[guide as keyof typeof guides]}
              />
            ) : route === "/installation" ? (
              <Installation />
            ) : route === "/recipes/search" ? (
              <>
                <PageHeader
                  eyebrow="RECIPES / 01"
                  title="搜索与网络"
                  description="从基础控件到完整设置流程。组件决定一致性，组合表达任务。"
                />
                <div className="recipe-shell">
                  <SearchRecipe />
                </div>
                <details className="recipe-source">
                  <summary>查看完整组合源码</summary>
                  <CodeBlock
                    label="SearchRecipe.tsx"
                    code={sources["./demos/search-recipe.tsx"] || ""}
                  />
                </details>
                <div className="site-callout">
                  这是产品层组合示例。浏览器检测、持久化与工具配置属于适配层；库中不读取这些业务信息。
                </div>
              </>
            ) : route === "/" ? (
              <Overview />
            ) : (
              <>
                <PageHeader
                  eyebrow="NOT FOUND"
                  title="页面不存在"
                  description="从左侧目录选择组件或设计规范。"
                />
                <a href="#/">返回概览</a>
              </>
            )}
            <footer className="site-footer">
              <span>Modera UI · 安静的表面，明确的回应。</span>
              <a href="#/guides/contributing">
                组件贡献约定 <ArrowUpRight size={12} />
              </a>
            </footer>
          </div>
        </main>
        <aside className="site-inspector" aria-label="预览偏好">
          <span className="site-nav-heading">全局预览</span>
          <p>同一套组件，不同的使用环境。</p>
          <label className="inspector-label">密度</label>
          <Select
            label="预览密度"
            value={density}
            onValueChange={(v) => setDensity(v as Density)}
            options={[
              { value: "comfortable", label: "舒适" },
              { value: "compact", label: "紧凑" },
            ]}
          />
          <div className="inspector-row">
            <label htmlFor="reduce-motion">减少动效</label>
            <Switch
              id="reduce-motion"
              label="减少动效"
              checked={motion === "reduced"}
              onCheckedChange={(v) => setMotion(v ? "reduced" : "system")}
            />
          </div>
          <hr />
          <span className="site-nav-heading">设计约束</span>
          <ul>
            <li>同组少一条线</li>
            <li>状态有真实依据</li>
            <li>操作有连续反馈</li>
            <li>工具保留自身特点</li>
          </ul>
          <a href="#/guides/design">
            阅读完整原则 <ArrowUpRight size={13} />
          </a>
          <div className="inspector-note">
            预览只操作演示数据。
            <br />
            组件库尚未公开发布。
          </div>
        </aside>
      </div>
    </UiProvider>
  );
}
function PageHeader({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <header className="page-header">
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  );
}
function Overview() {
  const Segment = demos["./demos/segment.tsx"]!.default,
    Tasks = demos["./demos/tasks.tsx"]!.default;
  return (
    <>
      <div className="overview-hero">
        <div className="hero-kicker">
          <span className="tiny-square" /> MODERA UI / FIRST EDITION
        </div>
        <h1>
          有秩序。
          <br />
          <span>也有温度。</span>
        </h1>
        <p>
          面向 Agent 产品的设计语言与 React 组件。
          <br />
          让信息更清楚，让每一次操作都恰到好处。
        </p>
        <div className="hero-actions">
          <a className="site-cta" href="#/components/button">
            探索组件 <ArrowRight size={16} />
          </a>
          <a href="#/guides/design">
            我们的设计方式 <ArrowUpRight size={14} />
          </a>
        </div>
        <span className="hero-caption">
          REACT 19 · TYPESCRIPT · ACCESSIBLE PRIMITIVES
        </span>
      </div>
      <div className="overview-grid">
        <a className="feature-tile" href="#/guides/design">
          <Layers size={21} />
          <strong>一个设计语言</strong>
          <p>颜色、层级、尺寸与动效都有明确依据。</p>
          <ArrowUpRight size={15} />
        </a>
        <a className="feature-tile" href="#/recipes/search">
          <MoveUpRight size={21} />
          <strong>完整的工作流</strong>
          <p>组件放回真实页面，再判断是否好用。</p>
          <ArrowUpRight size={15} />
        </a>
        <a className="feature-tile" href="#/guides/contributing">
          <BookOpen size={21} />
          <strong>可继续演进</strong>
          <p>为人和编码 Agent 准备的开发约定。</p>
          <ArrowUpRight size={15} />
        </a>
      </div>
      <div className="section-heading">
        <h2>从细节，到完整体验。</h2>
        <span>{catalog.length} 组组件与模式</span>
      </div>
      <div className="overview-previews">
        <section>
          <div className="preview-label">01 / 选择的连续性</div>
          <div className="overview-demo">
            <Segment />
          </div>
          <a href="#/components/segment">
            SegmentedControl <ArrowUpRight size={13} />
          </a>
        </section>
        <section>
          <div className="preview-label">02 / 有意义的进度</div>
          <div className="overview-demo">
            <Tasks />
          </div>
          <a href="#/components/tasks">
            TaskList <ArrowUpRight size={13} />
          </a>
        </section>
      </div>
      <div className="overview-recipe">
        <div>
          <span className="eyebrow">PUT IT TOGETHER</span>
          <h2>
            统一的是行为，
            <br />
            不是千篇一律的卡片。
          </h2>
          <p>
            看看搜索来源、代理模式与浏览器选择，如何在同一套设置结构中各得其所。
          </p>
          <a href="#/recipes/search">
            打开设置组合 <ArrowRight size={15} />
          </a>
        </div>
        <div className="mini-recipe">
          <span>连接方式</span>
          <div>
            <span>网络代理</span>
            <Segment />
          </div>
          <div>
            <span>检索浏览器</span>
            <Badge>自动选择</Badge>
          </div>
          <small>
            <Check size={12} /> 更改自动保存
          </small>
        </div>
      </div>
    </>
  );
}
function ComponentPage({ doc }: { doc: ComponentDoc }) {
  const [view, setView] = useState("preview");
  const Demo = demos[`./demos/${doc.id}.tsx`]?.default;
  return (
    <>
      <PageHeader
        eyebrow={`${doc.category.toUpperCase()} / COMPONENT`}
        title={doc.name}
        description={doc.summary}
      />
      <div className="preview-container">
        <div className="preview-toolbar">
          <div>
            <Button
              size="sm"
              variant={view === "preview" ? "secondary" : "ghost"}
              aria-pressed={view === "preview"}
              onClick={() => setView("preview")}
            >
              预览
            </Button>
            <Button
              size="sm"
              variant={view === "code" ? "secondary" : "ghost"}
              aria-pressed={view === "code"}
              onClick={() => setView("code")}
            >
              代码
            </Button>
          </div>
          <span>真实组件 · 演示数据</span>
        </div>
        {view === "preview" ? (
          <div
            className={`live-preview ${doc.category === "Agent" ? "live-preview-agent" : ""}`}
          >
            {Demo ? <Demo /> : <p>示例待补充。</p>}
          </div>
        ) : (
          <div className="source-view">
            <CodeBlock
              label={`${doc.id}.tsx`}
              code={sources[`./demos/${doc.id}.tsx`] || ""}
            />
          </div>
        )}
      </div>
      <div className="guidance-pair">
        <section>
          <span className="eyebrow">WHEN TO USE</span>
          <h2>适合这样用</h2>
          <p>{doc.use}</p>
        </section>
        <section>
          <span className="eyebrow">KEEP IN MIND</span>
          <h2>保留边界</h2>
          <p>{doc.avoid}</p>
        </section>
      </div>
      <h2 className="doc-section-title">状态覆盖</h2>
      <div className="state-list">
        {doc.states.map((s) => (
          <Badge key={s}>{s}</Badge>
        ))}
      </div>
      <h2 className="doc-section-title">API</h2>
      <div className="api-scroll">
        <table className="api-table">
          <thead>
            <tr>
              <th>属性</th>
              <th>类型</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            {doc.props.map((p) => (
              <tr key={p.name}>
                <td>
                  <code>{p.name}</code>
                  {p.required && <span className="required-mark"> *</span>}
                </td>
                <td>
                  <code>{p.type}</code>
                </td>
                <td>{p.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mu-hint">
        * 必填。完整类型声明随包分发；这份目录是选择与使用入口。
      </p>
    </>
  );
}
function GuidePage({ title, content }: { title: string; content: string }) {
  return (
    <>
      <span className="eyebrow">FOUNDATIONS / {title}</span>
      <article className="prose">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
      </article>
    </>
  );
}
function Installation() {
  return (
    <>
      <PageHeader
        eyebrow="GET STARTED"
        title="从一个组件开始。"
        description="独立 React 包，不需要 Modera 宿主、Electron 或模型服务。"
      />
      <div className="site-callout">
        0.1.0 是本地候选版本，尚未发布 npm。下面使用本地打包产物。
      </div>
      <h2 className="doc-section-title">1. 构建并打包</h2>
      <CodeBlock
        label="Terminal"
        code={
          "cd modera-ui\nnpm ci\nnpm run check\nnpm pack\n\n# 在你的 React 19 项目中\nnpm install /path/to/modera-ui-0.1.0.tgz"
        }
      />
      <h2 className="doc-section-title">2. 引入主题与样式</h2>
      <CodeBlock
        label="App.tsx"
        code={
          'import { UiProvider, Button } from "@modera/ui";\nimport { ToolResult } from "@modera/ui/agent";\nimport "@modera/ui/styles.css";\n\nexport function App() {\n  return <UiProvider theme="system" locale="zh-CN">\n    <ToolResult title="检索资料" state="success"\n      summary="找到两份参考资料" />\n    <Button onClick={() => console.log("continue")}>继续</Button>\n  </UiProvider>;\n}'
        }
      />
      <h2 className="doc-section-title">3. 按语义定制</h2>
      <CodeBlock
        label="brand.css"
        code={
          '.my-product {\n  --mu-accent: #485f94;\n  --mu-accent-text: #ffffff;\n  --mu-radius-md: 10px;\n}\n/* 将 className="my-product" 传给 UiProvider。\n   浅/深主题都需要验证对比度。 */'
        }
      />
      <p className="site-paragraph">
        基础组件从根入口导入；设置模式用 <code>@modera/ui/settings</code>；Agent
        展示用 <code>@modera/ui/agent</code>。样式仅加载一次。Portal
        保留在主题作用域内，页面不得覆盖内部 CSS 类。
      </p>
      <h2 className="doc-section-title">给编码 Agent 的入口</h2>
      <p className="site-paragraph">
        先读 modera-docs/docs/ui-library 下的开发约定
        和设计规范。公开目录可机器读取，示例源码与预览来自同一文件。
      </p>
      <div className="demo-row">
        <a href="./registry.json">
          组件目录 JSON <ArrowUpRight size={13} />
        </a>
        <a href="./llms.txt">
          llms.txt <ArrowUpRight size={13} />
        </a>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
