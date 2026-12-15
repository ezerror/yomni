import type { ConnectionInspection } from "@yomni/contracts";
import { runCli } from "../transport/probe";

function modelName(id: string) {
  const window = /\[(\d+[km])\]$/i.exec(id);
  const parts = id.slice(0, window?.index).split(/[-/]/).filter(Boolean);
  const labels: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (/^[a-z]+$/i.test(part)) {
      const version: string[] = [];
      while (/^(?:\d|[1-9]\d)$/.test(parts[i + 1] ?? "")) version.push(parts[++i]!);
      labels.push(/^gpt$/i.test(part) ? "GPT" : part[0]!.toUpperCase() + part.slice(1));
      if (version.length) labels.push(version.join(version.every(v => v.length === 2) ? " " : "."));
    } else {
      labels.push(/^\d.{0,2}$/.test(part) ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1));
    }
  }
  return labels.join(" ") + (window ? " (" + window[1]!.toUpperCase() + " context)" : "");
}

// A list operation does not confirm effort or image support. Probe options by ACP on demand.
export function parseKiroModels(stdout: string): ConnectionInspection["models"] {
  try {
    const listing = JSON.parse(stdout);
    if (!Array.isArray(listing?.models) ||
        (listing.default_model !== undefined && typeof listing.default_model !== "string")) return [];
    const models = [];
    for (const model of listing.models) {
      if (typeof model?.model_id !== "string" || !model.model_id.trim() ||
          (model.description !== undefined && typeof model.description !== "string")) return [];
      models.push({ id: model.model_id, name: modelName(model.model_id), reasoningEfforts: [] });
    }
    return models;
  } catch {
    return [];
  }
}

export async function kiroLaunch(executable: string, signal?: AbortSignal) {
  const version = await runCli(executable, ["--version"], undefined, 3000, signal).catch(() => undefined);
  signal?.throwIfAborted();
  if (version?.code !== 0) return;
  const match = /^(?:kiro(?:-cli)?(?:\s+version)?\s+)?v?(\d+)\.(\d+)\.\d+(?=\s|$)/i.exec(version.stdout.trim());
  if (!match || Number(match[1]) < 3 || (Number(match[1]) === 3 && Number(match[2]) < 1)) return;
  return {
    args: ["acp", "--agent-engine", "v3", "--auth-method", "cli"],
    async listModels() {
      const listing = await runCli(executable, ["chat", "--list-models", "--format", "json"], undefined, 10000)
        .catch(() => undefined);
      return listing?.code === 0 ? parseKiroModels(listing.stdout) : [];
    },
  };
}
