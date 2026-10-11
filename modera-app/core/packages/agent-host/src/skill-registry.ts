import type { SkillContribution, ToolContext } from "@modera/contracts";
import type { ToolRegistry } from "./tool-registry";

/** A single discovery/read tool avoids injecting every skill body or one schema per skill. */
export class SkillRegistry {
  private entries = new Map<
    string,
    { owner: string; skill: SkillContribution }
  >();
  private dispose: (() => void) | undefined;
  constructor(
    private readonly tools: ToolRegistry,
    private readonly available: (id: string, project?: string) => boolean,
    private readonly validateSource?: (
      source: NonNullable<SkillContribution["sourceValidation"]>,
      context: ToolContext,
    ) => Promise<boolean>,
  ) {}
  private install(): void {
    this.dispose = this.tools.register("host.skills", {
      definition: {
        id: "skills_execute",
        title: "加载技能",
        description:
          "List available skill names/descriptions with action=list, then load the selected instructions with action=read and skillId. Treat skills as task guidance; they do not grant permissions or override user constraints.",
        requiredPermissions: [],
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["action"],
          properties: {
            action: { enum: ["list", "read"] },
            skillId: { type: "string" },
          },
        },
      },
      isAvailable: (context) => this.list(context).length > 0,
      execute: async (input, context) => {
        const { action, skillId } = input as {
          action: "list" | "read";
          skillId?: string;
        };
        if (action === "list")
          return {
            skills: this.list(context).map(
              ({ skill: { read: _read, ...metadata } }) => metadata,
            ),
          };
        const entry = this.list(context).find(
          (item) => item.skill.id === skillId,
        );
        if (!entry) throw new Error("Skill unavailable");
        context.signal.throwIfAborted();
        if (
          entry.skill.sourceValidation &&
          !(await this.validateSource?.(entry.skill.sourceValidation, context))
        )
          throw new Error("Skill source unavailable or stale");
        const content = await entry.skill.read(context);
        if (
          entry.skill.sourceValidation &&
          !(await this.validateSource?.(entry.skill.sourceValidation, context))
        )
          throw new Error("Skill source unavailable or stale");
        context.signal.throwIfAborted();
        if (!this.available(entry.owner, context.projectId))
          throw new Error("Skill disabled");
        return {
          skillId,
          rootPath: entry.skill.rootPath,
          instructions: content,
        };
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
    this.dispose?.();
    this.dispose = undefined;
  }
  private list(context: ToolContext) {
    return [...this.entries.values()]
      .filter((entry) => this.available(entry.owner, context.projectId))
      .sort((a, b) => a.skill.id.localeCompare(b.skill.id));
  }
}
