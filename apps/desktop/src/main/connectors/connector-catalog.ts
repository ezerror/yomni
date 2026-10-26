import type { ConnectorDefinition } from "@anypal/contracts";

/** Presets are data, not individual plugins. No connections are enabled by this catalog. */
export const builtinConnectors: readonly ConnectorDefinition[] = [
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
    docsUrl: "https://docs.qq.com/openapi",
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
    docsUrl: "https://mcp.meeting.tencent.com",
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
    docsUrl: "https://www.yuque.com/yuque/yuque-open-api/api",
    fields: [
      {
        id: "token",
        title: "Personal token",
        locales: { zh: { title: "个人令牌" } },
        required: true,
        secret: true,
        target: { type: "env", name: "YUQUE_PERSONAL_TOKEN" },
      },
    ],
    connection: {
      type: "mcp",
      config: { transport: "stdio", command: "npx", args: ["-y", "yuque-mcp"] },
    },
  },
];
