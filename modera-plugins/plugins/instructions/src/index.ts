import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginModule, PromptSection } from "@modera/plugin-sdk";

/** Checked in order; every file found is contributed, attributed by filename. */
const candidates = ["AGENTS.md", "CLAUDE.md", ".cursorrules"] as const;

/** Skip pathologically large files instead of reading them into memory. */
const MAX_FILE_BYTES = 256 * 1024;
/** The host caps the total; this keeps one file from crowding out the others. */
const MAX_FILE_CHARS = 8000;

async function readSection(
  workspacePath: string,
  name: string,
  signal: AbortSignal,
): Promise<PromptSection | undefined> {
  try {
    const info = await stat(join(workspacePath, name));
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    signal.throwIfAborted();
    const text = (await readFile(join(workspacePath, name), "utf8")).slice(
      0,
      MAX_FILE_CHARS,
    );
    if (!text.trim()) return undefined;
    return { id: name, source: name, text };
  } catch {
    /* Missing or unreadable: simply not a project convention file. */
    return undefined;
  }
}

export const activate: PluginModule["activate"] = async () => ({
  promptSections: [
    {
      async provide(request) {
        const root = request.workspacePath;
        if (!root) return [];
        const sections: PromptSection[] = [];
        for (const name of candidates) {
          request.signal.throwIfAborted();
          const section = await readSection(root, name, request.signal);
          if (section) sections.push(section);
        }
        return sections;
      },
    },
  ],
});
