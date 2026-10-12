/** Test adapter for the plain-text model protocol; errors still use JSON. */
export function skillEnvelope(result: unknown) {
  if (typeof result !== "string" || !result.startsWith("<command-message>"))
    throw new Error(`Expected skill instructions: ${result}`);
  const boundary = result.lastIndexOf("\n\n<skill-info>\n");
  const info = result.slice(boundary);
  return {
    instructions: result
      .slice(
        result.indexOf("</command-message>") + "</command-message>".length,
        boundary,
      )
      .trim(),
    name: /^Skill Name: (.*)$/m.exec(info)?.[1],
    rootPath: /^Absolute Path: (.*)$/m.exec(info)?.[1],
  };
}

export function skillCatalog(description: string) {
  const catalog =
    /<available_skills>\n([\s\S]*?)\n<\/available_skills>/.exec(
      description,
    )?.[1] ?? "";
  return [
    ...catalog.matchAll(
      /<skill>\n<name>(.*?)<\/name>\n<description>([\s\S]*?)<\/description>/g,
    ),
  ].map((match) => ({
    skill: match[1]!,
    id: match[1]!,
    description: match[2]!,
  }));
}
