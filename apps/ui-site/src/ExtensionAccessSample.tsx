import {
  ExtensionAccessCatalog,
  useUi,
  type ExtensionAccessRow,
  type ExtensionAccessState,
} from "@yomni/ui";

export function ExtensionAccessSample({
  compact = false,
  state = "active",
}: {
  compact?: boolean;
  state?: ExtensionAccessState;
}) {
  const { locale } = useUi();
  const zh = locale.startsWith("zh");
  const t = (english: string, chinese: string) => (zh ? chinese : english);
  const storage = { id: "storage", title: t("Storage", "存储") };
  const runs = { id: "runs", title: t("Agent runs", "代理运行") };
  const agents = { id: "agents", title: t("Agents", "智能体") };
  const row = (
    entry: Partial<ExtensionAccessRow> &
      Pick<ExtensionAccessRow, "id" | "title" | "group" | "effect">,
  ): ExtensionAccessRow => ({
    description: "",
    tags: [],
    providerName: "Yomni",
    state,
    ...entry,
  });
  const requested: ExtensionAccessRow[] = [
    row({
      id: "yomni.storage.read",
      title: t("Read plugin storage", "读取插件存储"),
      description: t(
        "Read this plugin's saved values.",
        "读取本插件保存的数据。",
      ),
      reason: t("Load the plugin's settings page.", "加载插件设置页面。"),
      group: storage,
      effect: "read",
      scope: "global",
      parameters: ["key"],
    }),
    row({
      id: "yomni.storage.write",
      title: t("Write plugin storage", "写入插件存储"),
      description: t(
        "Save or remove this plugin's stored values.",
        "保存或移除本插件存储的数据。",
      ),
      group: storage,
      effect: "write",
      scope: "global",
      parameters: ["key", "value"],
    }),
    row({
      id: "yomni.runs.delegate",
      title: t("Delegate a run", "委派运行"),
      description: t(
        "Start an agent run in the selected project.",
        "在选定项目中启动代理运行。",
      ),
      group: runs,
      effect: "execute",
      scope: "project",
      parameters: ["prompt", "projectId"],
    }),
  ];
  const directoryTag = { id: "directory", title: t("Directory", "目录") };
  const settingsTag = {
    id: "configuration",
    title: t("Configuration", "配置"),
  };
  const provided: ExtensionAccessRow[] = [
    row({
      id: "ixam.agents.list",
      title: t("List agents", "列出智能体"),
      description: t(
        "List available agents and their supported tasks.",
        "列出可用智能体及其支持的任务。",
      ),
      group: agents,
      effect: "read",
      tags: [directoryTag],
      commandVisibility: "public",
    }),
    row({
      id: "ixam.agents.directory",
      title: t("Read the agent directory", "读取智能体目录"),
      description: t("Read the local agent catalog.", "读取本地智能体目录。"),
      group: agents,
      effect: "read",
      tags: [directoryTag],
      commandVisibility: "private",
    }),
    row({
      id: "ixam.agents.settings.get",
      title: t("Read agent settings", "读取智能体设置"),
      description: t(
        "Read an agent's current settings.",
        "读取智能体当前的设置。",
      ),
      group: agents,
      effect: "read",
      tags: [settingsTag],
      parameters: ["agentId"],
      commandVisibility: "private",
    }),
    row({
      id: "ixam.agents.settings.save",
      title: t("Save agent settings", "保存智能体设置"),
      description: t("Save settings for an agent.", "保存智能体设置。"),
      group: agents,
      effect: "write",
      tags: [settingsTag],
      parameters: ["agentId", "settings"],
      commandVisibility: "private",
    }),
    row({
      id: "ixam.agents.configure",
      title: t("Configure an agent", "调整智能体配置"),
      description: t(
        "Read settings and apply changes through an agent run.",
        "读取设置并通过代理运行应用调整。",
      ),
      group: agents,
      effect: "execute",
      effects: ["read", "write", "execute"],
      tags: [settingsTag],
      parameters: ["agentId", "instructions"],
      commandVisibility: "private",
    }),
  ].map((entry) => ({ ...entry, providerName: "ixam" }));
  const catalog = [
    ...requested,
    ...provided,
    row({
      id: "yomni.network.fetch",
      title: t("Send an HTTP request", "发送 HTTP 请求"),
      description: t(
        "Request data from an external service.",
        "向外部服务请求数据。",
      ),
      group: { id: "network", title: t("Connections", "连接") },
      effect: "external",
      state: "not-requested",
      parameters: ["url", "method"],
    }),
    row({
      id: "legacy.command",
      title: t("Legacy command", "旧版命令"),
      description: t(
        "The plugin has not declared this command's data effects.",
        "插件尚未声明此命令对数据的影响。",
      ),
      providerName: "Legacy plugin",
      group: { id: "other", title: t("Other", "其他") },
      effect: "unspecified",
      state: "provider-missing",
    }),
  ];
  return (
    <ExtensionAccessCatalog
      requested={requested}
      catalog={catalog}
      provided={provided}
      compact={compact}
      reviewContext={state === "review" ? "install" : "installed"}
    />
  );
}
