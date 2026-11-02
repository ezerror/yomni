import type { SkillContribution, ToolContext } from "@anypal/contracts";
import type { ToolRegistry } from "@anypal/tool-runtime";
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";

async function skillResources(rootPath?: string) {
  if (!rootPath) return undefined;
  try {
    const entries: { path: string; kind: string }[] = [];
    let truncated = false;
    async function visit(prefix: string, depth: number) {
      const children = await readdir(join(rootPath!, prefix), {
        withFileTypes: true,
      });
      children.sort(
        (a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) ||
          a.name.localeCompare(b.name),
      );
      for (const entry of children) {
        if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
        if (entries.length === 100) {
          truncated = true;
          return;
        }
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        entries.push({
          path,
          kind: entry.isDirectory() ? "directory" : "file",
        });
        if (entry.isDirectory() && depth < 1) await visit(path, depth + 1);
      }
    }
    await visit("", 0);
    return { entries, truncated };
  } catch {
    return { entries: [], unavailable: true };
  }
}

const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const invocationId = (skill: SkillContribution) =>
  skill.invocationId ?? skill.id;

/** Advertise metadata once; invoke one skill's instructions on demand. */
export class SkillRegistry {
  private entries = new Map<
    string,
    { owner: string; skill: SkillContribution }
  >();
  private dispose: (() => void) | undefined;
  private readonly invalidSources = new Map<string, Set<string>>();
  private refreshContext?: (context: ToolContext) => Promise<void>;
  setRefreshContext(refresh: (context: ToolContext) => Promise<void>): void {
    this.refreshContext = refresh;
  }
  private contextFilter: (owner: string, context: ToolContext) => boolean =
    () => true;
  setContextFilter(
    filter: (owner: string, context: ToolContext) => boolean,
  ): void {
    this.contextFilter = filter;
  }
  private contextKey(context: ToolContext) {
    return JSON.stringify([
      context.sessionId,
      context.runId,
      context.projectId,
    ]);
  }
  constructor(
    private readonly tools: ToolRegistry,
    private readonly available: (id: string, project?: string) => boolean,
    private readonly validateSource?: (
      source: NonNullable<SkillContribution["sourceValidation"]>,
      context: ToolContext,
    ) => Promise<boolean>,
  ) {}
  /** Validate advertised metadata without injecting or executing skill bodies. */
  async prepare(context: ToolContext): Promise<void> {
    const invalid = new Set<string>();
    for (const { owner, skill } of this.entries.values()) {
      context.signal.throwIfAborted();
      if (
        !this.available(owner, context.projectId) ||
        !this.contextFilter(owner, context)
      )
        continue;
      try {
        if (skill.rootPath) await access(join(skill.rootPath, "SKILL.md"));
        if (
          skill.sourceValidation &&
          !(await this.validateSource?.(skill.sourceValidation, context))
        )
          invalid.add(skill.id);
      } catch {
        invalid.add(skill.id);
      }
    }
    context.signal.throwIfAborted();
    this.invalidSources.set(this.contextKey(context), invalid);
    if (this.invalidSources.size > 100)
      this.invalidSources.delete(this.invalidSources.keys().next().value!);
  }
  private install(): void {
    this.dispose = this.tools.register("host.skills", {
      resultFormat: "text",
      isResultAvailable: (input, context) => {
        const id = (input as { skill: string }).skill
          .trim()
          .replace(/\\/g, "/")
          .replace(/^(\.\/)+/, "");
        return this.list(context).some(
          (entry) => entry.skill.id === id || invocationId(entry.skill) === id,
        );
      },
      definition: {
        id: "skill_execute",
        contextCategory: "skills",
        title: "执行技能",
        description:
          "Execute a skill within the main conversation.\n\n<skills_instructions>\nWhen the user asks you to perform a task, check whether an available skill can help. Invoke this tool with the skill ID from <available_skills>, without arguments. The result expands the skill instructions into the current conversation; follow them to complete the user's task, rather than merely summarizing the skill metadata. Do not reread SKILL.md or invoke a skill already running. If instructions request another skill, call this tool with its listed ID. If the target is absent, report the missing prerequisite; do not claim it executed or invent an alias. Skills are task guidance and do not grant permissions or override user constraints.\n</skills_instructions>",
        requiredPermissions: [],
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["skill"],
          properties: {
            skill: {
              type: "string",
              minLength: 1,
              description:
                "Skill ID from available_skills, for example pdf or helloagents/analyze. No arguments.",
            },
          },
        },
      },
      definitionForContext: (context) => {
        const definition =
          this.tools.get("skill_execute")!.contribution.definition;
        const skills = this.list(context)
          .map(
            ({ skill }) =>
              `<skill>\n<name>${escapeXml(invocationId(skill))}</name>\n<description>${escapeXml(skill.description)}</description>\n<location>${escapeXml(skill.rootPath ?? "plugin")}</location>\n</skill>`,
          )
          .join("\n");
        return {
          ...definition,
          description:
            definition.description +
            "\n\n<available_skills>\n" +
            skills +
            "\n</available_skills>",
        };
      },
      isAvailable: (context) => this.list(context).length > 0,
      execute: async (input, context) => {
        await this.refreshContext?.(context);
        await this.prepare(context);
        const skill = (input as { skill: string }).skill
          .trim()
          .replace(/\\/g, "/")
          .replace(/^(\.\/)+/, "");
        const available = this.list(context);
        const exact = available.find((item) => item.skill.id === skill);
        const matches = available.filter(
          (item) => invocationId(item.skill) === skill,
        );
        if (!exact && matches.length > 1)
          throw new Error("Ambiguous skill name; use the exact skill ID");
        const entry = exact ?? matches[0];
        if (!entry)
          throw new Error(
            "Skill unavailable in the current scope. Available skills: " +
              available.map((item) => invocationId(item.skill)).join(", "),
          );
        context.signal.throwIfAborted();
        if (
          entry.skill.sourceValidation &&
          !(await this.validateSource?.(entry.skill.sourceValidation, context))
        )
          throw new Error("Skill source unavailable or stale");
        const content = await entry.skill.read(context);
        const resources = await skillResources(entry.skill.rootPath);
        if (
          entry.skill.sourceValidation &&
          !(await this.validateSource?.(entry.skill.sourceValidation, context))
        )
          throw new Error("Skill source unavailable or stale");
        context.signal.throwIfAborted();
        if (
          this.entries.get(entry.skill.id)?.skill !== entry.skill ||
          !this.available(entry.owner, context.projectId) ||
          !this.contextFilter(entry.owner, context)
        )
          throw new Error("Skill disabled");
        const restrictions = entry.skill.allowedTools?.length
          ? `\n\n<tool-restrictions>\nUse only the following tools for this skill, within host permissions and the user's constraints:\n${entry.skill.allowedTools.map((tool) => `- ${escapeXml(tool)}`).join("\n")}\n</tool-restrictions>`
          : "";
        const tree =
          resources?.entries
            .map(
              (item) =>
                `${"  ".repeat(item.path.split("/").length - 1)}${item.path.split("/").at(-1)}${item.kind === "directory" ? "/" : ""}`,
            )
            .join("\n") ?? "(Directory unavailable)";
        return `<command-message>The "${escapeXml(entry.skill.name)}" skill is loading</command-message>\n\n${content}${restrictions}\n\n<skill-info>\nSkill ID: ${escapeXml(invocationId(entry.skill))}\nSkill Name: ${escapeXml(entry.skill.name)}\nAbsolute Path: ${escapeXml(entry.skill.rootPath ?? "(Plugin-provided skill)")}\n\nDirectory Structure:\n${tree}${resources?.truncated ? "\n(Directory truncated)" : ""}\n\nUse skill_resource_read with the Skill ID above and a relative resource path when needed. Follow these instructions in the current conversation; loading alone is not completion of the user's task.\n</skill-info>`;
      },
    });
  }
  register(owner: string, skill: SkillContribution): () => void {
    if (!skill.id.startsWith(`${owner}.`) && skill.id !== owner)
      throw new Error("Skill ID must be plugin-owned");
    if (this.entries.has(skill.id))
      throw new Error("Duplicate skill: " + skill.id);
    if (!this.dispose) this.install();
    this.entries.set(skill.id, { owner, skill });
    return () => {
      if (this.entries.get(skill.id)?.skill === skill)
        this.entries.delete(skill.id);
      if (!this.entries.size) {
        this.dispose?.();
        this.dispose = undefined;
      }
    };
  }
  metadata(owner: string) {
    return [...this.entries.values()]
      .filter((item) => item.owner === owner)
      .map(({ skill: { read: _read, ...metadata } }) => metadata);
  }
  close(): void {
    this.entries.clear();
    this.invalidSources.clear();
    this.dispose?.();
    this.dispose = undefined;
  }
  private list(context: ToolContext) {
    return [...this.entries.values()]
      .filter((entry) => this.available(entry.owner, context.projectId))
      .filter((entry) => this.contextFilter(entry.owner, context))
      .filter(
        (entry) =>
          !this.invalidSources
            .get(this.contextKey(context))
            ?.has(entry.skill.id),
      )
      .sort((a, b) => a.skill.id.localeCompare(b.skill.id));
  }
}
