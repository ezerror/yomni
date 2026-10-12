/** Decode the host's plain-text skill envelope for presentation only. */
export function parseSkillResult(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return undefined;
  const command = /^<command-message>The "([\s\S]*?)" skill is loading<\/command-message>\s*/.exec(value);
  const infoStart = value.lastIndexOf("\n\n<skill-info>\n");
  if (!command || infoStart < command[0].length || !value.endsWith("</skill-info>")) return undefined;
  const decode = (text: string) => text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const info = value.slice(infoStart);
  const expanded = value.slice(command[0].length, infoStart);
  const restrictions = /\n\n<tool-restrictions>\n([\s\S]*?)\n<\/tool-restrictions>$/.exec(expanded);
  const field = (name: string) => decode(new RegExp(`^${name}: (.*)$`, "m").exec(info)?.[1] ?? "");
  return {
    name: field("Skill Name") || decode(command[1]!),
    skillId: field("Skill ID"),
    rootPath: field("Absolute Path"),
    instructions: restrictions ? expanded.slice(0, restrictions.index) : expanded,
    allowedTools: restrictions?.[1]?.split("\n").filter(line => line.startsWith("- ")).map(line => decode(line.slice(2))) ?? [],
    resourceTree: /Directory Structure:\n([\s\S]*?)\n\nUse skill_resource_read/.exec(info)?.[1] ?? "",
  };
}
