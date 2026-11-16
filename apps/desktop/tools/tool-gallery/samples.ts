// Synthetic fixtures only. No tools are executed and no application data is read.
const page = {
  instanceId: "tab-preview",
  title: "Yomni · 设计系统",
  url: "https://example.com/design",
  active: true,
  loading: false,
};
const text =
  "设计语言以清晰的信息层次为基础。通过一致的间距、语义色彩与轻量动效，让重要内容更容易被发现。\n\n使用图标表达操作类型，用结果指标概括输出，保留随时展开的详细信息。";
const file = {
  status: "applied",
  path: "src/theme.ts",
  before: 'export const accent = "#666666";\nexport const radius = 4;',
  after: 'export const accent = "#3977f6";\nexport const radius = 10;',
  startLine: 1,
  bytes: 84,
};
export const samples: Record<string, { input: unknown; output: unknown }> = {
  filesystem_read: {
    input: { path: "src/" },
    output: {
      type: "directory",
      path: "src/",
      entries: [
        { name: "components", type: "directory" },
        { name: "theme.ts", type: "file" },
        { name: "App.tsx", type: "file" },
      ],
      hasMore: false,
    },
  },
  filesystem_create: {
    input: { path: "src/theme.ts", content: file.after },
    output: { ...file, before: "" },
  },
  filesystem_replace_edit: {
    input: {
      path: file.path,
      searchContent: "#666666",
      replaceContent: "#3977f6",
    },
    output: { ...file },
  },
  filesystem_copy: {
    input: {
      path: "src/theme.ts",
      sourceFilePath: "src/legacy-theme.ts",
      sourceStartLine: 1,
      sourceEndLine: 2,
      deleteSource: true,
    },
    output: {
      status: "applied",
      path: "src/theme.ts",
      sourceFilePath: "src/legacy-theme.ts",
      deleteSource: true,
      changes: [
        { path: "src/theme.ts", before: "", after: file.after, startLine: 1 },
        {
          path: "src/legacy-theme.ts",
          before: file.after,
          after: "",
          startLine: 1,
        },
      ],
    },
  },
  filesystem_batch_edit: {
    input: {
      files: [
        {
          path: "src/theme.ts",
          edits: [{ searchContent: "#666666", replaceContent: "#3977f6" }],
        },
        {
          path: "src/App.tsx",
          edits: [{ searchContent: "Hello", replaceContent: "Welcome" }],
        },
      ],
    },
    output: {
      status: "applied",
      files: [file, { ...file, path: "src/App.tsx" }],
    },
  },
  grep_search: {
    input: { pattern: "accent", path: "src", glob: "*.ts" },
    output: {
      matches: [
        {
          path: "src/theme.ts",
          line: 1,
          text: 'export const accent = "#3977f6";',
        },
        {
          path: "src/config.ts",
          line: 12,
          text: "theme: { accent: colors.blue }",
        },
      ],
      hasMore: false,
    },
  },
  research_project: {
    input: {
      objective: "定位主题颜色",
      queries: [{ pattern: "accent", path: "src" }],
    },
    output: {
      objective: "定位主题颜色",
      readOnly: true,
      groups: [
        {
          query: 1,
          pattern: "accent",
          evidence: [
            {
              path: "src/theme.ts",
              line: 1,
              text: "export const accent = '#3977f6';",
            },
          ],
          uncertainties: [],
        },
      ],
      evidenceCount: 1,
      uncertainties: [],
    },
  },
  glob_files: {
    input: { glob: "**/*.tsx" },
    output: {
      files: [
        "src/App.tsx",
        "src/components/Button.tsx",
        "src/components/ToolCard.tsx",
        "src/components/Sidebar.tsx",
      ],
      hasMore: false,
    },
  },
  web_search: {
    input: { query: "界面设计 信息层次 动效" },
    output: {
      query: "界面设计 信息层次 动效",
      engine: "bing",
      status: "ok",
      results: [
        {
          title: "Designing a clear visual hierarchy",
          url: "https://example.com/design",
          snippet: text,
          source: "example.com",
        },
        {
          title: "Motion that guides attention",
          url: "https://example.org/motion",
          snippet:
            "Use motion to explain a change of state. Keep decorative animation subtle and respect reduced motion preferences.",
          source: "example.org",
        },
      ],
    },
  },
  web_fetch: {
    input: { url: page.url },
    output: {
      title: page.title,
      url: page.url,
      text: text.repeat(12),
      truncated: false,
    },
  },
  terminal_execute: {
    input: { command: "npm run build", description: "构建项目并检查产物" },
    output: {
      command: "npm run build",
      cwd: "D:/projects/yomni",
      description: "构建项目并检查产物",
      output:
        "vite building for production…\n✓ 171 modules transformed.\n✓ built in 1.6s\n\nBuild completed successfully.",
      exitCode: 0,
      status: "completed",
      durationMs: 1600,
    },
  },
  terminal_session: {
    input: { action: "list" },
    output: {
      sessions: [
        {
          sessionId: "dev-server",
          command: "npm run dev",
          status: "running",
          pid: 1234,
        },
      ],
      output: "Local: http://localhost:5173/",
    },
  },
  terminal_open: {
    input: { cwd: "D:/projects/yomni" },
    output: {
      tabId: "preview-terminal",
      cwd: "D:/projects/yomni",
      status: "running",
    },
  },
  terminal_send: {
    input: { tabId: "preview-terminal", input: "npm run build" },
    output: { tabId: "preview-terminal", sent: true },
  },
  terminal_read: {
    input: { tabId: "preview-terminal" },
    output: {
      tabId: "preview-terminal",
      output: "Build completed successfully.",
      nextCursor: 29,
    },
  },
  terminal_resize: {
    input: { tabId: "preview-terminal", cols: 100, rows: 30 },
    output: { tabId: "preview-terminal", cols: 100, rows: 30 },
  },
  terminal_wait: {
    input: { tabId: "preview-terminal" },
    output: { tabId: "preview-terminal", status: "running" },
  },
  terminal_close: {
    input: { tabId: "preview-terminal" },
    output: { tabId: "preview-terminal", closed: true },
  },
  terminal_focus: {
    input: { tabId: "preview-terminal" },
    output: { tabId: "preview-terminal", focused: true },
  },
  terminal_list: {
    input: {},
    output: { tabs: [{ tabId: "preview-terminal", status: "running" }] },
  },
  todo_manage: {
    input: { action: "get" },
    output: {
      todos: [
        { id: "1", content: "梳理工具返回结构", status: "completed" },
        { id: "2", content: "统一图标与摘要设计", status: "inProgress" },
        { id: "3", content: "完成桌面回归验收", status: "pending" },
      ],
    },
  },
  ask_user_question: {
    input: {
      questions: [
        {
          title: "这次希望先优化哪个方向？",
          options: ["工具卡片", "对话排版", "侧栏导航"],
          multiSelect: false,
        },
      ],
    },
    output: {
      question: "这次希望先优化哪个方向？",
      answers: ["工具卡片"],
      selectedOptions: ["工具卡片"],
      cancelled: false,
    },
  },
  browser_create: { input: { url: page.url }, output: page },
  browser_navigate: { input: { url: page.url }, output: page },
  browser_click: {
    input: { selector: "#save-settings" },
    output: { clicked: true },
  },
  browser_screenshot: {
    input: {},
    output: { ...page, width: 1280, height: 720 },
  },
  browser_devtools: {
    input: { action: "ax" },
    output: {
      nodes: [
        { role: "heading", name: "设计系统", backendDOMNodeId: 12 },
        { role: "button", name: "保存设置", backendDOMNodeId: 21 },
        { role: "textbox", name: "搜索组件", backendDOMNodeId: 30 },
      ],
      contentTrust: "untrusted",
    },
  },
  browser_wait: {
    input: { selector: "#results", state: "visible", timeoutMs: 10000 },
    output: { matched: true },
  },
  browser_press_key: {
    input: { key: "Control+Enter" },
    output: { pressed: "Control+Enter" },
  },
  browser_hover: {
    input: { selector: "#navigation" },
    output: { hovered: true },
  },
  browser_select_option: {
    input: { selector: "#theme", values: ["light"] },
    output: { values: ["light"] },
  },
  browser_close: {
    input: { instanceId: "tab-preview" },
    output: { closed: "tab-preview" },
  },
  browser_focus: { input: { instanceId: "tab-preview" }, output: page },
  browser_list: {
    input: {},
    output: [
      page,
      {
        ...page,
        instanceId: "tab-two",
        title: "组件文档",
        url: "https://example.com/components",
        active: false,
      },
    ],
  },
  browser_type: {
    input: { selector: "#search", text: "design system", clear: true },
    output: { typed: 13 },
  },
  browser_evaluate: {
    input: {
      expression:
        "({ title: document.title, readyState: document.readyState })",
    },
    output: {
      title: page.title,
      readyState: "complete",
      interactiveElements: 24,
    },
  },
  browser_upload_file: {
    input: {
      selector: "input[type=file]",
      files: ["D:/projects/yomni/report.pdf"],
    },
    output: { uploaded: 1 },
  },
  browser_back: {
    input: {},
    output: { ...page, url: "https://example.com/", title: "主页" },
  },
  browser_forward: { input: {}, output: page },
  browser_get_tab_content: {
    input: { maxChars: 18000 },
    output: {
      ...page,
      text,
      elements: [{ ref: "1", role: "button", text: "保存设置" }],
    },
  },
};
export const extraSamples = [
  {
    id: "file-content",
    tool: "filesystem_read",
    input: { path: "src/theme.ts" },
    output: {
      path: "src/theme.ts",
      type: "file",
      encoding: "utf8",
      content:
        '1: export const theme = {\n2:   accent: "#3977f6",\n3:   radius: 10\n4: };',
      totalLines: 4,
      hasMore: false,
    },
  },
  {
    id: "cookie-list",
    tool: "browser_devtools",
    input: { action: "cookies", domain: "example.com" },
    output: {
      ...page,
      cookies: [
        {
          name: "session",
          domain: "example.com",
          value: "••••",
          httpOnly: true,
          secure: true,
          path: "/",
        },
      ],
      total: 1,
      masked: true,
    },
  },
  {
    id: "cookie-delete",
    tool: "browser_devtools",
    input: { action: "cookieDelete", name: "session", domain: "example.com" },
    output: { ...page, deleted: 1 },
  },
  {
    id: "console",
    tool: "browser_devtools",
    input: { action: "console" },
    output: [
      { level: 1, message: "App initialized" },
      { level: 2, message: "Deprecated option: legacyTheme" },
    ],
  },
  {
    id: "empty-search",
    tool: "grep_search",
    input: { pattern: "unused_token" },
    output: { matches: [], hasMore: false },
  },
];
export const markdown = `## 为工具建立清晰的信息层次

轻量的视觉反馈可以让过程更容易理解。**重要结果优先**，细节随时可查。

| 类型 | 展示重点 | 视觉反馈 |
| :--- | :--- | :--- |
| 网络搜索 | 来源与摘要 | 蓝色来源计数 |
| 网页读取 | 标题与正文 | 青色字符统计 |
| 文件编辑 | 修改前后差异 | 增删语义色 |
| 浏览器等待 | 目标与条件 | 计时与呼吸动效 |

### 一致，但不单调

- 图标表达工具类别，颜色辅助识别。
- 成功、失败、等待各有明确反馈。
- 原始数据保留在 \`调用详情\` 中。

> 动效用于解释状态变化。系统开启减少动态效果时，会自动停用装饰动画。

\`\`\`typescript
export const theme = {
  accent: "#3977f6",
  radius: 10,
  motion: "subtle",
};
\`\`\`

查看 [设计规范](https://example.com/design) 了解更多。`;
