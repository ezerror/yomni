import { createHash } from "node:crypto";
import type { PluginManifest } from "@modera/contracts";
import { readJson, writeJson } from "../infrastructure/atomic-json";

/** Deterministic JSON so a fingerprint depends on content, not key order. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(",")}}`;
}

/** Changes whenever anything a user agreed to changes, permissions included. */
export function manifestFingerprint(manifest: PluginManifest): string {
  return createHash("sha256").update(stableStringify(manifest)).digest("hex");
}

interface LedgerData {
  granted: Record<string, string>;
}

/**
 * Remembers which manifest the user actually confirmed for each plugin.
 *
 * Composition can ask for a plugin to be enabled, but asking is not granting:
 * a confirmation is bound to one exact manifest and is required before a plugin
 * activates. Keeping this record also answers "what did the user agree to",
 * which a one-shot confirmation token cannot.
 */
export class GrantLedger {
  private data: LedgerData = { granted: {} };
  private queue = Promise.resolve();
  constructor(private readonly file: string) {}

  async initialize(): Promise<void> {
    const raw = await readJson<Partial<LedgerData>>(this.file, { granted: {} });
    this.data = {
      granted:
        raw && typeof raw.granted === "object" && raw.granted
          ? { ...raw.granted }
          : {},
    };
  }

  isGranted(id: string, manifest: PluginManifest): boolean {
    return this.data.granted[id] === manifestFingerprint(manifest);
  }

  grant(id: string, manifest: PluginManifest): Promise<void> {
    return this.write((next) => {
      next.granted[id] = manifestFingerprint(manifest);
    });
  }

  revoke(id: string): Promise<void> {
    return this.write((next) => {
      delete next.granted[id];
    });
  }

  /** Carries existing enablement over without demanding a new confirmation. */
  adopt(entries: Readonly<Record<string, string>>): Promise<void> {
    return this.write((next) => {
      for (const [id, fingerprint] of Object.entries(entries))
        next.granted[id] ??= fingerprint;
    });
  }

  private write(mutate: (next: LedgerData) => void): Promise<void> {
    const result = this.queue.then(async () => {
      const next = structuredClone(this.data);
      mutate(next);
      await writeJson(this.file, next);
      this.data = next;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
