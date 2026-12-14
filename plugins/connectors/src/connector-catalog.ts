import type { ConnectorDefinition } from "@yomni/contracts";

/** Presets are data, not individual plugins. No connections are enabled by this catalog. */
export const builtinConnectors: readonly ConnectorDefinition[] = [
  {
    id: "github",
    name: "GitHub",
    description: "Review pull requests, issues and code.",
    locales: { zh: { description: "查看合并请求、议题和代码" } },
    category: "development",
    icon: "github",
    docsUrl: "https://github.com/github/github-mcp-server",
    fields: [
      {
        id: "token",
        title: "Personal access token",
        locales: { zh: { title: "个人访问令牌" } },
        secret: true,
        required: true,
        target: { type: "header", name: "Authorization", prefix: "Bearer " },
      },
    ],
    connection: {
      type: "mcp",
      config: { transport: "http", url: "https://api.githubcopilot.com/mcp/" },
    },
  },
  {
    id: "figma",
    name: "Figma",
    description: "Reference design files and components.",
    locales: { zh: { description: "引用设计稿和组件" } },
    category: "development",
    icon: "figma",
    docsUrl:
      "https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/",
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.figma.com/mcp",
        oauth: {},
      },
    },
  },
  {
    id: "deepwiki",
    name: "DeepWiki",
    description: "Ask questions about public GitHub repositories.",
    locales: { zh: { description: "检索和理解公开 GitHub 仓库。" } },
    category: "development",
    icon: "code",
    docsUrl: "https://docs.devin.ai/work-with-devin/deepwiki-mcp",
    connection: {
      type: "mcp",
      config: { transport: "http", url: "https://mcp.deepwiki.com/mcp" },
    },
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, read and edit pages and databases.",
    locales: { zh: { description: "搜索、读取和编辑页面与数据库。" } },
    category: "knowledge",
    icon: "file",
    docsUrl: "https://developers.notion.com/docs/mcp",
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.notion.com/mcp",
        oauth: {},
      },
    },
  },
  {
    id: "tencent-docs",
    name: "Tencent Docs",
    description: "Read and manage Tencent documents.",
    locales: { zh: { name: "腾讯文档", description: "读取和管理腾讯文档。" } },
    category: "office",
    icon: "file",
    docsUrl: "https://docs.qq.com/open/auth/mcp.html",
    fields: [
      {
        id: "token",
        title: "Token",
        required: true,
        secret: true,
        target: { type: "header", name: "Authorization" },
      },
    ],
    connection: {
      type: "mcp",
      config: { transport: "http", url: "https://docs.qq.com/openapi/mcp" },
    },
  },
  {
    id: "tencent-meeting",
    name: "Tencent Meeting",
    description: "Access meeting records and information.",
    locales: {
      zh: { name: "腾讯会议", description: "访问会议记录与会议信息。" },
    },
    category: "office",
    icon: "message",
    docsUrl: "https://meeting.tencent.com/ai-skill.html",
    fields: [
      {
        id: "token",
        title: "Token",
        required: true,
        secret: true,
        target: { type: "header", name: "X-Tencent-Meeting-Token" },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.meeting.tencent.com/mcp/wemeet-open/v1",
        headers: { "X-Skill-Version": "v1.0.1" },
      },
    },
  },
  {
    id: "yuque",
    name: "Yuque",
    description:
      "Search, read and edit Yuque knowledge bases through the official MCP server.",
    locales: {
      zh: {
        name: "语雀",
        description: "通过官方 MCP 检索、读取和编辑知识库。",
      },
    },
    category: "knowledge",
    icon: "file",
    docsUrl:
      "https://github.com/yuque/yuque-mcp-server/blob/main/README.zh-CN.md",
    fields: [
      {
        id: "token",
        title: "Personal token",
        locales: { zh: { title: "个人令牌" } },
        required: true,
        secret: true,
        target: { type: "env", name: "YUQUE_TOKEN" },
      },
      {
        id: "host",
        title: "Yuque host (optional)",
        locales: {
          zh: {
            title: "语雀空间地址（可选）",
            description:
              "团队 Token 或私有部署填写空间地址，例如 https://your-space.yuque.com。",
          },
        },
        target: { type: "env", name: "YUQUE_HOST" },
      },
    ],
    connection: {
      type: "mcp",
      config: { transport: "stdio", command: "npx", args: ["-y", "yuque-mcp"] },
    },
  },
  {
    id: "tencent-lexiang",
    name: "Tencent Lexiang",
    description: "Search, read, create, and manage knowledge-base documents",
    locales: {
      zh: {
        name: "腾讯乐享",
        description: "知识库检索、阅读、创建与文档管理",
      },
    },
    category: "office",
    icon: "tencent-lexiang",
    docsUrl: "https://qclaw.qq.com/docs/211858629271314432",
    fields: [
      {
        id: "company_from",
        title: "Company ID",
        required: true,
        secret: false,
        target: {
          type: "query",
          name: "company_from",
        },
        locales: {
          zh: {
            title: "企业标识（company_from）",
          },
        },
      },
      {
        id: "token",
        title: "Access token",
        required: true,
        secret: true,
        target: {
          type: "header",
          name: "Authorization",
          prefix: "Bearer ",
        },
        locales: {
          zh: {
            title: "访问令牌",
          },
        },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.lexiang-app.com/mcp?preset=meta",
      },
    },
  },
  {
    id: "tencent-weiyun",
    name: "Tencent Weiyun",
    description:
      "Official MCP: list, upload, download, share, and manage cloud files",
    locales: {
      zh: {
        name: "腾讯微云",
        description: "官方 MCP：网盘列表、上传、下载、分享与文件管理",
      },
    },
    category: "office",
    icon: "tencent-weiyun",
    docsUrl: "https://www.weiyun.com/act/openclaw",
    fields: [
      {
        id: "token",
        title: "MCP Token",
        required: true,
        secret: true,
        target: {
          type: "header",
          name: "WyHeader",
          prefix: "mcp_token=",
        },
        description:
          "Paste the token value only, without mcp_token= or environment variable syntax.",
        locales: {
          zh: {
            description: "仅填写 Token 的值，不含 mcp_token= 或环境变量名称。",
          },
        },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://www.weiyun.com/api/v3/mcpserver",
      },
    },
  },
  {
    id: "didi",
    name: "DiDi",
    description: "Ride estimates and booking, place search, and trip routing",
    locales: {
      zh: {
        name: "滴滴",
        description: "网约车预估/叫车、地点检索与出行路线规划",
      },
    },
    category: "travel",
    icon: "didi",
    docsUrl: "https://mcp.didichuxing.com/api",
    fields: [
      {
        id: "api_key",
        title: "MCP Key",
        required: true,
        secret: true,
        target: {
          type: "query",
          name: "key",
        },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.didichuxing.com/mcp-servers",
      },
    },
  },
  {
    id: "tencent-ardot",
    name: "Tencent Ardot",
    description:
      "Official Tencent design-platform MCP: read/write drafts, design systems, and export",
    locales: {
      zh: {
        name: "腾讯设计 Ardot",
        description: "腾讯设计平台官方 MCP：设计稿读写、设计系统与导出",
      },
    },
    category: "office",
    icon: "tencent-ardot",
    docsUrl: "https://docs.ardot.tencent.com/ardot-mcp/introduction.html",
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://ardot.tencent.com/mcp",
        oauth: {},
      },
    },
  },
  {
    id: "youdao-note",
    name: "Youdao Note",
    description: "Official MCP: create, search, organize, and manage notes",
    locales: {
      zh: {
        name: "有道云笔记",
        description: "官方 MCP：笔记创建、搜索、整理与管理",
      },
    },
    category: "knowledge",
    icon: "youdao-note",
    docsUrl: "https://qclaw.qq.com/docs/207508177113886720",
    fields: [
      {
        id: "token",
        title: "API Key",
        required: true,
        secret: true,
        target: {
          type: "header",
          name: "x-api-key",
        },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "sse",
        url: "https://open.mail.163.com/api/ynote/mcp/sse",
      },
    },
  },
  {
    id: "openalex",
    name: "OpenAlex",
    description:
      "Official MCP: search scholarly works, citations, research entities, and statistics",
    locales: {
      zh: {
        name: "OpenAlex",
        description: "官方 MCP：检索学术文献、引文、研究实体与统计分析",
      },
    },
    category: "knowledge",
    icon: "openalex",
    docsUrl: "https://help.openalex.org/access/connector/",
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.openalex.org/mcp",
        oauth: {
          scopes: ["openalex:query"],
        },
      },
    },
  },
  {
    id: "dida365",
    name: "TickTick",
    description: "Official MCP: tasks, lists, habits, and focus records",
    locales: {
      zh: {
        name: "滴答清单",
        description: "官方 MCP：任务、清单、习惯与专注记录",
      },
    },
    category: "productivity",
    icon: "dida365",
    docsUrl: "https://help.dida365.com/articles/7438132116019216384",
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://mcp.dida365.com",
        oauth: {
          scopes: ["tasks:read", "tasks:write"],
        },
      },
    },
  },
  {
    id: "dify",
    name: "Dify",
    description: "Connect the MCP endpoint of a published Dify app or workflow",
    locales: {
      zh: {
        name: "Dify",
        description: "连接 Dify 已发布应用或工作流的 MCP 服务",
      },
    },
    category: "self_hosted",
    icon: "dify",
    docsUrl: "https://docs.dify.ai/",
    fields: [
      {
        id: "mcp_url",
        title: "MCP Server URL",
        required: true,
        secret: true,
        target: {
          type: "url",
          name: "url",
        },
        description:
          "Paste the full MCP Server URL from your published Dify app or workflow.",
        locales: {
          zh: {
            description:
              "粘贴 Dify 已发布应用或工作流中完整的 MCP Server URL。",
          },
        },
      },
    ],
    connection: {
      type: "mcp",
      config: {
        transport: "http",
        url: "https://example.invalid/mcp",
      },
    },
  },
];
