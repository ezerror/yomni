import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AcpHandshake } from "./acp-session";
import { z } from "zod";

export interface InstructionLaunch {
  args?: string[];
  env?: NodeJS.ProcessEnv;
  release(): Promise<void>;
}

export function grokRules(text: string, restoring: boolean) {
  return restoring ? undefined : { rules: text };
}
export function kiroSteering(text: string, restoring: boolean) {
  return restoring
    ? undefined
    : {
        kiro: {
          steering: [{ name: "yomni", inclusion: "always", content: text }],
        },
      };
}
const appendCapability = z.object({
  antigravity: z.object({ systemPrompt: z.object({ append: z.literal(true) }) }),
});
export function antigravityPrompt(
  text: string,
  _restoring: boolean,
  handshake: AcpHandshake,
) {
  const meta = handshake.agentCapabilities?._meta;
  if (!appendCapability.safeParse(meta).success)
    throw new Error(
      "Update Antigravity to use goal mode or switch to the default mode.",
    );
  return { antigravity: { systemPrompt: { append: text } } };
}

export function appendInstruction(content: string | undefined, path: string) {
  let config;
  try {
    config = content?.trim() ? JSON.parse(content) : {};
  } catch {
    return;
  }
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    (config.instructions !== undefined && !Array.isArray(config.instructions))
  )
    return;
  return JSON.stringify({
    ...config,
    instructions: [...(config.instructions ?? []), path],
  });
}

// CLI processes can overlap, even for the same chat. A private directory per
// process makes the cleanup lifetime independent of later starts or retries.
export function instructionFile(kind: "copilot" | "droid" | "kilo") {
  return async (root: string, text: string): Promise<InstructionLaunch> => {
    const folder = join(root, "acp-instructions");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const dir = await mkdtemp(join(folder, kind + "-"));
    const release = () =>
      rm(dir, { recursive: true, force: true, maxRetries: 4 });
    try {
      if (kind === "copilot") {
        if (dir.includes(","))
          throw new Error(
            "Use a data folder without commas for Copilot goal mode.",
          );
        const subdir = join(dir, ".github", "instructions");
        await mkdir(subdir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(subdir, "yomni.instructions.md"),
          '---\napplyTo: "**"\n---\n' + text + "\n",
          { mode: 0o600, flag: "wx" },
        );
        const dirs = [process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS?.trim(), dir]
          .filter(Boolean)
          .join(",");
        return { env: { COPILOT_CUSTOM_INSTRUCTIONS_DIRS: dirs }, release };
      }
      const file = join(dir, "goal.md");
      await writeFile(file, text + "\n", { mode: 0o600, flag: "wx" });
      if (kind === "droid")
        return { args: ["--append-system-prompt-file", file], release };
      const content = appendInstruction(process.env.KILO_CONFIG_CONTENT, file);
      if (!content)
        throw new Error("Check KILO_CONFIG_CONTENT before using goal mode.");
      return { env: { KILO_CONFIG_CONTENT: content }, release };
    } catch (error) {
      await release().catch(() => {});
      throw error;
    }
  };
}
