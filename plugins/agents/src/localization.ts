import { MODEL_SELECTION_UNAVAILABLE_MESSAGE } from "./model-selection.ts";

export const agentMessages: Record<string, string> = {
  Copy: "副本",
  Assistant: "助手",
  Code: "代码",
  Explore: "探索",
  Research: "研究",
  Creative: "创意",
  Team: "团队",
  "Restored unsaved changes": "已恢复未保存的修改",
  "Could not retain the draft. Save your changes before closing settings.":
    "无法保留未保存的草稿，请先保存更改再关闭设置。",
  "Coordinate team members to complete the task. Use agent_roles to inspect members and agent_spawn to assign scoped tasks. Verify reports before delivery.":
    "协调团队成员完成用户任务。通过 agent_roles 查看成员，使用 agent_spawn 分配范围明确的子任务，核验报告后交付。",
  "Enter a name and instructions before saving.":
    "请填写名称和工作指令后保存。",
  "Choose at least one team member.": "请至少选择一位团队成员。",
  "Saved. Applies to new conversations.": "已保存，将在新会话中生效",
  "Created a copy": "已创建副本",
  "Configuration updated": "已更新配置",
  "Unavailable tool (remove or enable it)": "不可用工具（请移除或重新启用）",
  "Unavailable member (remove or restore it)": "不可用成员（请移除或恢复）",
  "Settings connection interrupted. Reopen settings.":
    "设置页面连接中断，请重新打开设置。",
  Retry: "重试",
  "New team": "新建团队",
  "New agent": "新建智能体",
  "Project configuration": "当前项目的独立配置",
  "Personal configuration, available in all projects":
    "个人配置，可在所有项目中使用",
  "Agents and teams": "智能体与团队",
  "Copy configuration": "复制配置",
  "Restore agent": "恢复智能体",
  "Archive agent": "归档智能体",
  "Unsaved changes": "有未保存的修改",
  "Changes apply to new conversations": "修改将在新会话中生效",
  Cancel: "取消",
  "Save changes": "保存更改",
  "Basic information": "基本信息",
  "Give it a clear identity so you know whom to ask.":
    "给它一个明确的身份，让你随时知道该找谁。",
  "Agent icon": "智能体图标",
  Icon: "图标",
  Name: "名称",
  "For example: Product engineering team": "例如：产品研发团队",
  "For example: Code reviewer": "例如：代码审查员",
  Description: "简介",
  "Describe what it does well": "用一句话说明它擅长什么",
  Instructions: "工作指令",
  "Define the coordinator role, responsibilities and delivery requirements.":
    "定义协调者的职责、分工方式和交付要求。",
  "Define responsibilities, steps and output requirements.":
    "定义职责、处理步骤和输出要求。越具体，协作越稳定。",
  "Describe how this agent works and the rules it should follow…":
    "描述这个智能体如何工作，以及需要遵循的约定…",
  "/ 32,000 characters. Project rules and host permissions still apply.":
    "/ 32,000 字符。项目约定与宿主权限仍然生效。",
  "Tool scope": "工具范围",
  "Read-only tools": "只读工具",
  "Inherit available tools": "继承当前可用工具",
  "Custom tools": "自定义工具",
  "Allowed tools": "允许使用的工具",
  "Search and select tools": "搜索并选择工具",
  "Tool scope limits capabilities without bypassing approval. Only host-run API models are supported.":
    "工具范围限制可调用的能力，不会跳过宿主审批。仅支持由宿主运行的 API 模型。",
  "Team members": "团队成员",
  "The coordinator assigns scoped tasks using member configurations.":
    "协调者会读取成员配置，将范围明确的任务分配给合适的人。",
  "Select members": "选择成员",
  "Search agents": "搜索智能体",
  "Up to four child tasks run at once. Members share the project directory; define file ownership in their instructions.":
    "最多四个子任务同时运行。成员共享项目目录，指令中应明确文件分工。",
  "Execution limits": "执行限制",
  "Leave blank for no cumulative limits. Optional limits apply to steps, duration or total input and output tokens across turns. Configuration is fixed when a conversation starts.":
    "留空时主会话和子任务均不设累计上限。填写后才限制步数、时长或 Token；Token 按各轮输入和输出累计。配置会在新会话创建时固定。",
  "Maximum steps": "最大步数",
  "Maximum duration (seconds)": "最长时间（秒）",
  "Token limit": "Token 上限",
  Default: "默认",
  "Configuration scope": "配置范围",
  "Project overrides affect this project only. Other projects use the personal configuration.":
    "项目覆盖只影响当前项目，其他项目继续使用个人配置。",
  "Project override": "当前项目覆盖",
  "Personal configuration": "个人配置",
  ", archived": "，已归档",
  "Create project override": "为当前项目创建覆盖",
  "Remove project override": "移除项目覆盖",
  "Save changes before changing the scope.": "保存更改后可调整配置范围。",
  "Save reusable ways of working and assign tasks to the right agents.":
    "把常用的工作方式保存下来，让合适的智能体接手任务。",
  "Refresh list": "刷新列表",
  "Search names or descriptions": "搜索名称或简介",
  "Filter agents": "智能体筛选",
  All: "全部",
  Agent: "智能体",
  Archived: "已归档",
  "Loading agents…": "正在读取智能体…",
  "Could not load agents. Retry.": "无法加载智能体，请重试。",
  members: "位成员",
  "Current project": "当前项目",
  Personal: "个人",
  "No matching agents. Try another search.":
    "没有匹配的智能体，试试其他关键词。",
  "No archived agents.": "没有已归档的智能体。",
  "Create a configuration to get started.": "这里还没有配置，创建一个开始吧。",
  "Keep these changes?": "保留这次修改？",
  "You have unsaved changes. Save before returning or continue editing.":
    "你还有未保存的配置，可以保存后返回，或者继续编辑。",
  "Continue editing": "继续编辑",
  "Discard changes": "放弃修改",
  "Save and return": "保存并返回",
  "Existing conversations keep their original configuration.":
    "已有会话始终保留启动时的配置。",
  "Remove project override?": "移除项目覆盖？",
  "Restore agent?": "恢复智能体？",
  "Archive agent?": "归档智能体？",
  "Use the personal configuration again. Existing conversations are unaffected.":
    "恢复使用个人配置，已有会话不受影响。",
  "Restored agents are available in new conversations.":
    "恢复后可以在新会话中选择。",
  "Archived agents are hidden from new conversation choices. Existing conversations retain their configuration.":
    "归档后不再出现在新会话选择中，已有会话保留配置。",
  Confirm: "确认",
  "You can undo this action in settings.": "此操作可以在设置中撤销。",
  "Check the name, instructions and team members.":
    "请检查名称、工作指令和团队成员",
  "Invalid tool configuration. Select the tools again.":
    "工具配置无效，请重新选择",
  "Invalid icon. Select another icon.": "图标无效，请重新选择",
  "Invalid model configuration. Select a model again.":
    "模型配置无效，请重新选择模型",
  "Limits must be positive integers. Check steps, duration and token limits.":
    "运行限制须为正整数，请检查步数、时限和 Token 上限",
  "Choose a project before saving a project configuration.":
    "请先选择项目，再保存项目配置",
  "Configuration changed in another window. Refresh and retry.":
    "配置已在其他窗口更新，请刷新后重试",
  "Too many agents or duplicate identifiers.": "智能体数量过多或名称标识重复",
  "Choose a project before changing its configuration.":
    "请先选择项目，再调整项目配置",
  "This is already a project configuration. Refresh to edit it.":
    "此配置已属于当前项目，请刷新后编辑",
  "This is not a project override. Refresh and retry.":
    "此配置不是项目覆盖，请刷新后重试",
  "This configuration is unavailable. Refresh and retry.":
    "此配置已不可用，请刷新后重试",
  "This project already has an override. Refresh to edit it.":
    "当前项目已有覆盖，请刷新后编辑",
  "This agent was archived or removed. Choose another agent.":
    "智能体已归档或删除，请重新选择",
  "This team has unavailable members. Choose another agent or team.":
    "团队包含不可用成员，请选择其他智能体或团队。",
  "This team has no members. Choose another agent or team.":
    "团队中没有成员，请选择其他智能体或团队。",
  "Choose team members first.": "请先为团队选择成员",
  "This operation was cancelled. Reopen agent settings and retry.":
    "操作已取消，请重新打开智能体设置后重试",
  "Could not read or save configurations. Refresh agent settings and retry.":
    "未能读取或保存配置，请刷新智能体设置后重试",
  "Could not complete the action. Retry, or check that the plugin is enabled.":
    "未能完成操作，请重试；若仍然失败，请检查插件是否已启用。",
  "Choose an available model and one of its supported reasoning efforts before saving.":
    "请选择可用模型及其支持的推理强度后保存。",
  Organization: "组织架构",
  "Reporting structure": "汇报结构",
  "Reports to": "汇报给",
  "Team coordinator": "团队协调者",
  "Choose one manager from this team for each reporting member and remove any reporting cycles.":
    "请为有汇报关系的成员选择一位本团队内的直属主管，并移除循环汇报关系。",
};
const englishByChinese = new Map(
  Object.entries(agentMessages).map(([en, zh]) => [zh, en]),
);
export function agentText(
  locale: string,
  value: string,
  chinese?: string,
): string {
  const english = englishByChinese.get(value) ?? value;
  return locale.startsWith("zh")
    ? (agentMessages[english] ?? chinese ?? value)
    : english;
}
export function agentErrorMessage(error: unknown, locale: string): string {
  const raw = error instanceof Error ? error.message : "";
  const known =
    englishByChinese.get(raw) ??
    (Object.hasOwn(agentMessages, raw) ? raw : undefined);
  return agentText(
    locale,
    raw.includes(MODEL_SELECTION_UNAVAILABLE_MESSAGE)
      ? "Choose an available model and one of its supported reasoning efforts before saving."
      : (known ??
          "Could not complete the action. Retry, or check that the plugin is enabled."),
  );
}
