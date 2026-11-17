/** Older GitHub installs already retain enough source information to recover their publisher avatar offline. */
export function githubSkillIcon(
  source: string | undefined,
): string | undefined {
  if (!source) return undefined;
  let owner =
    /^([A-Za-z0-9_.-]+)\/[A-Za-z0-9_.-]+@[A-Za-z0-9_. -]{1,120}$/.exec(
      source,
    )?.[1];
  if (!owner) {
    try {
      const url = new URL(source);
      const parts = url.pathname.split("/").filter(Boolean);
      if (url.hostname === "github.com" && parts.length >= 2) owner = parts[0];
    } catch {
      return undefined;
    }
  }
  return owner ? `https://github.com/${owner}.png?size=80` : undefined;
}
