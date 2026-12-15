import type { ConnectionInspection } from "@yomni/contracts";
import { z } from "zod";
import { runCli } from "../transport/probe";

export const openCodeEnv = { OPENCODE_CLIENT: "acp", OPENCODE_ENABLE_QUESTION_TOOL: "false" };
export const kiloEnv = { KILO_ENABLE_QUESTION_TOOL: "false" };

const metadata = z.object({
  name: z.string().min(1).optional(),
  variants: z.record(z.unknown()).optional(),
});

// OpenCode 1.x emits an ID on its own line followed by an optional JSON object.
// Only the top-level brace is unindented. Keep the first row for duplicate IDs.
export function openCodeListing(stdout: string): ConnectionInspection["models"] {
  const rows = stdout.split(/\r?\n/);
  const result = new Map<string, ConnectionInspection["models"][number]>();
  for (let i = 0; i < rows.length; i++) {
    const id = rows[i]!.split(" — ", 1)[0]!.trim();
    const slash = id.indexOf("/");
    if (slash < 1 || slash === id.length - 1 || /\s/.test(id) || id.startsWith("{")) continue;
    let details: z.infer<typeof metadata> | undefined;
    if (rows[i + 1]?.startsWith("{")) {
      const start = ++i;
      if (!rows[i]!.trimEnd().endsWith("}")) {
        while (i < rows.length && rows[i]!.trimEnd() !== "}") i++;
      }
      try {
        details = metadata.parse(JSON.parse(rows.slice(start, i + 1).join("\n")));
      } catch { /* The model ID remains usable without variant metadata. */ }
    }
    if (result.has(id)) continue;
    const variants = Object.keys(details?.variants ?? {}).filter(Boolean);
    const preferred = variants.includes("default") ? "default" : variants[0];
    const reasoningOptions = variants.length ? [...new Set([...variants, "default"])].map(value => ({
      id: value,
      label: value.split(/[-_]/).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(" "),
      ...(value === preferred && { isDefault:true }),
    })) : [];
    result.set(id, { id, name: details?.name ? id.slice(0, slash + 1) + details.name : id,
      reasoningEfforts: [], reasoningOptions });
  }
  return [...result.values()];
}

export async function inspectOpenCodeModels(executable: string) {
  const version = await runCli(executable, ["--version"], openCodeEnv, 3000).catch(() => undefined);
  if (version?.code !== 0 || !/^(?:opencode\s+)?v?1\.\d+\.\d+(?:[-+\s]|$)/i.test(version.stdout.trim())) return [];
  return listModels(executable, openCodeEnv);
}

export function inspectKiloModels(executable: string) {
  return listModels(executable, kiloEnv);
}

async function listModels(executable: string, env: NodeJS.ProcessEnv) {
  const listing = await runCli(executable, ["models", "--verbose"], env, 10000).catch(() => undefined);
  return listing?.code === 0 ? openCodeListing(listing.stdout) : [];
}
