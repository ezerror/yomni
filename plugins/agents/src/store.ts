import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  DelegateDefinition,
  ConversationExecutorDefinition,
} from "@yomni/contracts";
import { isReasoningEffort } from "./model-selection.ts";
import { agentText } from "./localization.ts";
import { validConversationReporting } from "@yomni/contracts";
import type { AgentReportingEdge } from "../shared/organization.ts";

export interface Profile {
  id: string;
  name: string;
  description: string;
  kind: "agent" | "team";
  prompt: string;
  tools?: DelegateDefinition["tools"];
  selection?: DelegateDefinition["selection"];
  icon?: "bot" | "code" | "compass" | "book" | "sparkles" | "users";
  limits?: DelegateDefinition["limits"];
  members: string[];
  reportsTo?: AgentReportingEdge[];
  archived: boolean;
}
interface State {
  revision: number;
  personal: Profile[];
  projects: Record<string, Profile[]>;
}
export const templates: Profile[] = [
  {
    id: "reviewer",
    icon: "code",
    name: "代码审查员",
    description: "检查正确性、边界与回归风险",
    kind: "agent",
    prompt:
      "审查用户指定的代码。先理解上下文，只读检查，按严重程度报告有依据的问题和具体位置；不要自行修改文件。",
    members: [],
    archived: false,
  },
  {
    id: "planner",
    icon: "compass",
    name: "实现规划师",
    description: "梳理约束、实施顺序与验证方法",
    kind: "agent",
    prompt:
      "阅读项目约定和相关代码，制定可执行的实现计划，列出涉及模块和验证方式。只读分析，不自行修改文件。",
    members: [],
    archived: false,
  },
  {
    id: "researcher",
    icon: "book",
    name: "研究助手",
    description: "整理资料与源码证据",
    kind: "agent",
    prompt:
      "基于可核查的资料与源码回答问题，区分事实、推断和未知，给出文件位置或来源。只读研究。",
    members: [],
    archived: false,
  },
  {
    id: "implementer",
    icon: "bot",
    name: "实现工程师",
    description: "完成范围明确的实现与验证",
    kind: "agent",
    prompt:
      "先读项目约定，完成分配范围内的实现和适当验证，保留他人修改，报告变更、验证及限制。",
    tools: "inherit",
    members: [],
    archived: false,
  },
  {
    id: "engineering",
    icon: "users",
    name: "研发团队",
    description: "规划、实现、审查协作",
    kind: "team",
    prompt:
      "你负责协调研发任务。先用 agent_roles 获取成员的职责与工具；创建应用、实现功能或调查问题时，通过 agent_spawn 实际委派适合成员能力的任务，单文件应用也应安排实现或独立审查。只有只读成员时，你负责实现并委派规划或审查。明确任务范围、文件分工和验收条件，最多四个子任务并发，避免同时写同一文件；有依赖的任务按顺序执行。持续推进主任务，等待子任务报告，核验并整合结果后交付。通常安排一轮聚焦审查，修复有依据的实质问题后自行做针对性验证；不要每次修改都重启全面复审，满足验收条件即交付并说明验证限制。普通问答或用户明确要求不委派时直接完成。",
    tools: "inherit",
    members: ["planner", "implementer", "reviewer"],
    archived: false,
  },
];
function validate(profile: Profile) {
  if (
    !profile ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(profile.id) ||
    typeof profile.name !== "string" ||
    !profile.name.trim() ||
    profile.name.length > 120 ||
    typeof profile.prompt !== "string" ||
    !profile.prompt.trim() ||
    profile.prompt.length > 32000 ||
    typeof profile.description !== "string" ||
    profile.description.length > 2000 ||
    !["agent", "team"].includes(profile.kind) ||
    typeof profile.archived !== "boolean" ||
    !Array.isArray(profile.members) ||
    profile.members.length > 32 ||
    new Set(profile.members).size !== profile.members.length ||
    profile.members.some((id) => typeof id !== "string")
  )
    throw new Error("请检查名称、工作指令和团队成员");
  if (
    profile.reportsTo !== undefined &&
    (profile.kind !== "team" ||
      !validConversationReporting(profile.members, profile.reportsTo))
  )
    throw new Error(
      "Choose one manager from this team for each reporting member and remove any reporting cycles.",
    );
  if (
    profile.tools !== undefined &&
    profile.tools !== "inherit" &&
    (!Array.isArray(profile.tools) ||
      profile.tools.length > 256 ||
      profile.tools.some((id) => typeof id !== "string"))
  )
    throw new Error("工具配置无效，请重新选择");
  if (
    profile.icon !== undefined &&
    !["bot", "code", "compass", "book", "sparkles", "users"].includes(
      profile.icon,
    )
  )
    throw new Error("图标无效，请重新选择");
  if (profile.selection !== undefined) {
    const selection = profile.selection;
    if (
      !selection ||
      typeof selection !== "object" ||
      Array.isArray(selection) ||
      typeof selection.profileId !== "string" ||
      !selection.profileId.trim() ||
      typeof selection.model !== "string" ||
      !selection.model.trim() ||
      !isReasoningEffort(selection.reasoningEffort) ||
      (selection.cliReasoning !== undefined &&
        typeof selection.cliReasoning !== "string")
    )
      throw new Error("模型配置无效，请重新选择模型");
  }
  if (profile.limits !== undefined) {
    if (
      !profile.limits ||
      typeof profile.limits !== "object" ||
      Array.isArray(profile.limits) ||
      Object.entries(profile.limits).some(
        ([key, value]) =>
          !["maxSteps", "maxTokens", "maxDurationMs"].includes(key) ||
          !Number.isSafeInteger(value) ||
          value <= 0,
      )
    )
      throw new Error("运行限制须为正整数，请检查步数、时限和 Token 上限");
  }
}
export class AgentStore {
  private state: State = {
    revision: 0,
    personal: structuredClone(templates),
    projects: {},
  };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<(projectId: string | null) => void>();
  onChanged(listener: (projectId: string | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
  }
  async load() {
    try {
      const value = JSON.parse(
        await readFile(join(this.directory, "agents.json"), "utf8"),
      ) as State;
      if (
        !Number.isSafeInteger(value.revision) ||
        !Array.isArray(value.personal) ||
        !value.projects ||
        typeof value.projects !== "object"
      )
        throw new Error("Invalid agent library");
      for (const rows of [value.personal, ...Object.values(value.projects)]) {
        if (
          !Array.isArray(rows) ||
          rows.length > 200 ||
          new Set(rows.map((row) => row.id)).size !== rows.length
        )
          throw new Error("Invalid agent library");
        rows.forEach(validate);
      }
      this.state = value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  snapshot(projectId: string | null) {
    const rows = new Map<string, Profile & { scope: "personal" | "project" }>(
      this.state.personal.map((row) => [row.id, { ...row, scope: "personal" }]),
    );
    for (const row of (projectId ? this.state.projects[projectId] : []) ?? [])
      rows.set(row.id, { ...row, scope: "project" });
    return structuredClone({
      revision: this.state.revision,
      rows: [...rows.values()],
    });
  }
  async change(
    projectId: string | null,
    scope: "personal" | "project",
    revision: number,
    edit: (rows: Profile[]) => void,
  ) {
    if (scope === "project" && !projectId)
      throw new Error("请先选择项目，再保存项目配置");
    const operation = this.queue
      .catch(() => {})
      .then(async () => {
        if (revision !== this.state.revision)
          throw new Error("配置已在其他窗口更新，请刷新后重试");
        const next = structuredClone(this.state);
        const rows =
          scope === "personal"
            ? next.personal
            : (next.projects[projectId!] ??= []);
        edit(rows);
        if (
          rows.length > 200 ||
          new Set(rows.map((row) => row.id)).size !== rows.length
        )
          throw new Error("智能体数量过多或名称标识重复");
        rows.forEach(validate);
        next.revision++;
        await mkdir(this.directory, { recursive: true });
        const temporary = join(this.directory, `agents-${randomUUID()}.tmp`);
        await writeFile(temporary, JSON.stringify(next), "utf8");
        await rename(temporary, join(this.directory, "agents.json"));
        this.state = next;
        for (const listener of this.listeners) {
          try {
            listener(scope === "personal" ? null : projectId);
          } catch {
            // Observers cannot roll back saved data.
          }
        }
      });
    this.queue = operation;
    return operation;
  }
  async save(
    projectId: string | null,
    scope: "personal" | "project",
    revision: number,
    profile: Profile,
  ) {
    const saved = structuredClone(profile);
    validate(saved);
    saved.name = saved.name.trim();
    saved.description = saved.description.trim();
    await this.change(projectId, scope, revision, (rows) => {
      const index = rows.findIndex((row) => row.id === saved.id);
      if (index >= 0) rows[index] = saved;
      else rows.push(saved);
    });
  }
  async mutate(
    projectId: string | null,
    scope: "personal" | "project",
    revision: number,
    id: string,
    operation: "copy" | "archive" | "override" | "reset",
    locale = "en",
  ) {
    if (
      (operation === "override" ||
        operation === "reset" ||
        scope === "project") &&
      !projectId
    )
      throw new Error("请先选择项目，再调整项目配置");
    if (operation === "override" && scope !== "personal")
      throw new Error("此配置已属于当前项目，请刷新后编辑");
    if (operation === "reset" && scope !== "project")
      throw new Error("此配置不是项目覆盖，请刷新后重试");
    await this.change(
      projectId,
      operation === "override" ? "project" : scope,
      revision,
      (rows) => {
        const source = (
          scope === "personal"
            ? this.state.personal
            : (this.state.projects[projectId!] ?? [])
        ).find((row) => row.id === id);
        if (!source) throw new Error("此配置已不可用，请刷新后重试");
        const index = rows.findIndex((row) => row.id === id);
        if (operation === "copy") {
          rows.push({
            ...structuredClone(source),
            id: randomUUID(),
            name: `${source.name.slice(0, 114)} ${agentText(locale, "Copy")}`,
            archived: false,
          });
        } else if (operation === "override") {
          if (index >= 0) throw new Error("当前项目已有覆盖，请刷新后编辑");
          rows.push(structuredClone(source));
        } else if (operation === "reset") {
          rows.splice(index, 1);
        } else {
          rows[index]!.archived = !source.archived;
        }
      },
    );
  }
  resolve(
    projectId: string | undefined,
    id: string,
  ): ConversationExecutorDefinition {
    const { revision, rows } = this.snapshot(projectId ?? null);
    const profile = rows.find((row) => row.id === id && !row.archived);
    if (!profile) throw new Error("智能体已归档或删除，请重新选择");
    const role = (row: Profile): DelegateDefinition => ({
      id: row.id,
      name: row.name,
      prompt: row.prompt,
      ...(row.icon ? { icon: row.icon } : {}),
      ...(row.tools !== undefined ? { tools: row.tools } : {}),
      ...(row.selection ? { selection: row.selection } : {}),
      ...(row.limits ? { limits: row.limits } : {}),
    });
    const members =
      profile.kind === "team"
        ? profile.members.map((memberId) => {
            const member = rows.find(
              (row) =>
                row.id === memberId && !row.archived && row.kind === "agent",
            );
            if (!member)
              throw new Error("This team has unavailable members. Choose another agent or team.");
            return role(member);
          })
        : [];
    if (profile.kind === "team" && !members.length)
      throw new Error("This team has no members. Choose another agent or team.");
    return {
      id: profile.id,
      name: profile.name,
      description: profile.description,
      kind: profile.kind,
      ...(profile.icon ? { icon: profile.icon } : {}),
      revision: String(revision),
      role: role(profile),
      members,
      ...(profile.reportsTo?.length ? { reportsTo: profile.reportsTo } : {}),
    };
  }
}
