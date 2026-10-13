import { readdir, realpath, stat } from "@modera/plugin-sdk/workspace-fs";
import {
  isRemotePath,
  join,
  relative,
} from "@modera/plugin-sdk/workspace-path";
import { localSkillSource } from "./local-skill-source";
import type { PluginSource } from "@modera/plugin-host";
import { isWorkspaceDisconnected } from "../infrastructure/optional-remote-operations";

/** CLI installs are data-only skills, including directory symlinks used by skills CLIs. */
export async function scanSkillDirectory(root: string, signal?: AbortSignal) {
  const sources: PluginSource[] = [];
  const errors = new Map<string, string>();
  signal?.throwIfAborted();
  if (isWorkspaceDisconnected(root)) return { sources, errors };
  const visited = new Set<string>();
  let budget = 2000;
  async function visit(path: string, depth: number): Promise<void> {
    signal?.throwIfAborted();
    if (depth > 12 || budget-- <= 0) {
      errors.set(root, "Skill directory scan limit reached");
      return;
    }
    let entries;
    try {
      const canonical = await realpath(path);
      if (visited.has(canonical)) return;
      visited.add(canonical);
      entries = await readdir(path, { withFileTypes: true });
    } catch (cause) {
      // Optional discovery roots are not installed plugins. An offline SSH
      // workspace must not appear as a broken extension in the global catalog.
      if (
        isRemotePath(root) &&
        /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|SSH_WORKSPACE_OFFLINE|SSH workspace unavailable/.test(
          String(cause),
        )
      )
        return;
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        errors.set(path, String(cause));
      return;
    }
    // Native installs are explicitly registered. Do not activate an interrupted or uninstalled package by scanning it.
    if (
      entries.some(
        (entry) => entry.name === ".modera-install.json" && entry.isFile(),
      )
    )
      return;
    if (entries.some((entry) => entry.name === "SKILL.md")) {
      try {
        const id = relative(root, path).replace(/\\/g, "/");
        if (id)
          sources.push(
            await localSkillSource(join(path, "SKILL.md"), undefined, id),
          );
      } catch (cause) {
        errors.set(path, String(cause));
      }
      // Snow also discovers nested skill directories; templates/examples remain excluded.
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (
        entry.name.startsWith(".") ||
        ["node_modules", "templates", "examples"].includes(entry.name)
      )
        continue;
      // The native installer owns these directories; unresolved plans must stay inert.
      if (depth === 0 && ["staging", "installed"].includes(entry.name))
        continue;
      const child = join(path, entry.name);
      if (
        entry.isDirectory() ||
        (entry.isSymbolicLink() &&
          (await stat(child).catch(() => undefined))?.isDirectory())
      )
        await visit(child, depth + 1);
    }
  }
  await visit(root, 0);
  return { sources, errors };
}
