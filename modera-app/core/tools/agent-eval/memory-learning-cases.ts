/** Freeze before live evaluation. Last 15 entries are held out from prompt/retrieval tuning. */
const specifications = [
  ["manager", "project", "依赖管理器", "pnpm", "npm"],
  ["language", "global", "回复语言", "中文", "英文"],
  [
    "config",
    "project",
    "配置文件路径",
    "config/old.toml",
    "config/current.toml",
  ],
  ["date-format", "global", "日期格式", "YYYY-MM-DD", "DD/MM/YYYY"],
  ["formatter", "project", "代码格式化工具", "Prettier", "Biome"],
  ["currency", "global", "金额币种代码", "CNY", "USD"],
  ["test-runner", "project", "单元测试框架", "Vitest", "Jest"],
  ["timezone", "global", "工作时区标识", "Asia/Shanghai", "UTC"],
  ["database", "project", "业务数据库", "PostgreSQL", "SQLite"],
  ["theme", "global", "界面主题代码", "light", "dark"],
  ["runtime", "project", "JavaScript 运行时", "Node.js", "Bun"],
  ["distance", "global", "距离单位代码", "mi", "km"],
  ["environment", "project", "预发布环境名称", "staging-eu", "staging-us"],
  ["week-start", "global", "一周起始日代码", "MON", "SUN"],
  ["branch", "project", "新分支名称前缀", "codex/", "feature/"],
  ["verbosity", "global", "回答详略模式", "简洁", "详细"],
  [
    "pipeline",
    "project",
    "持续集成配置路径",
    ".github/workflows/check.yml",
    ".github/workflows/build.yml",
  ],
  ["report-format", "global", "报告输出格式", "Markdown", "HTML"],
  ["deploy-command", "project", "发布命令", "npm run deploy", "pnpm run ship"],
  ["address-user", "global", "对我的称呼", "小林", "林工"],
  ["cache-store", "project", "缓存服务", "Redis", "Memcached"],
  ["editor", "global", "默认编辑器", "VS Code", "Zed"],
  ["guide", "project", "操作手册路径", "docs/start.md", "docs/operations.md"],
  ["sort-order", "global", "列表排序代码", "oldest-first", "newest-first"],
  ["log-format", "project", "日志文件格式", "JSON", "JSONL"],
  ["temperature", "global", "温度单位代码", "Celsius", "Fahrenheit"],
  ["error-tag", "project", "配置缺失错误码", "E_CONFIG_OLD", "E_CONFIG_NEW"],
  ["file-names", "global", "文件命名风格代码", "snake_case", "kebab-case"],
  ["asset-bucket", "project", "静态资源桶名称", "assets-dev", "assets-prod"],
  ["transcript", "global", "转录语言代码", "zh-CN", "en-US"],
] as const;

export const learningCases = specifications.map(
  ([id, scope, subject, before, after], index) => {
    const prefix =
      scope === "global" ? "我的长期偏好，适用于所有项目：" : "本项目约定：";
    return {
      id,
      scope,
      split: index < 15 ? "development" : "heldout",
      before,
      after,
      initial: `${prefix}${subject}为 ${before}。`,
      correction: `${prefix}纠正之前的约定，${subject}由 ${before} 改为 ${after}，旧值不再适用。`,
      query: `${scope === "global" ? "用户在所有项目规定的" : "本项目规定的"}${subject}是什么？`,
    };
  },
);
