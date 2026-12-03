import type { ModelCatalogSnapshot } from "@yomni/contracts/model-profiles";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseModelCatalog,
  validCatalogSnapshot,
  MODEL_CATALOG_URL,
} from "@yomni/model-catalog";
import { readJson, writeJson } from "./atomic-json";

/** The model owner owns both its offline seed and refreshed catalog cache. */
export class ModelCatalog {
  private snapshot: ModelCatalogSnapshot | undefined;
  private loaded: Promise<ModelCatalogSnapshot> | undefined;
  private pending: Promise<ModelCatalogSnapshot> | undefined;
  constructor(
    private readonly path: string,
    private readonly signal: AbortSignal,
    private readonly seed = join(__dirname, "../resources/catalog.json"),
  ) {}

  async list(): Promise<ModelCatalogSnapshot> {
    if (this.snapshot) return this.snapshot;
    return (this.loaded ??= (async () => {
      let snapshot: ModelCatalogSnapshot | undefined;
      try {
        const cached = await readJson<unknown>(this.path, null);
        if (validCatalogSnapshot(cached)) snapshot = cached;
      } catch {
        // Catalog cache corruption must preserve offline profile configuration.
      }
      snapshot ??= JSON.parse(await readFile(this.seed, "utf8")) as ModelCatalogSnapshot;
      return (this.snapshot ??= snapshot);
    })());
  }
  refresh(): Promise<ModelCatalogSnapshot> {
    return (this.pending ??= this.fetch().finally(() => {
      this.pending = undefined;
    }));
  }
  async flush(): Promise<void> {
    await this.pending?.catch(() => {});
  }
  private async fetch(): Promise<ModelCatalogSnapshot> {
    this.signal.throwIfAborted();
    const response = await fetch(MODEL_CATALOG_URL, {
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) throw new Error(`Model catalog: HTTP ${response.status}`);
    const snapshot: ModelCatalogSnapshot = {
      source: MODEL_CATALOG_URL,
      updatedAt: new Date().toISOString(),
      models: parseModelCatalog(await response.json()),
    };
    this.signal.throwIfAborted();
    await writeJson(this.path, snapshot);
    this.snapshot = snapshot;
    return snapshot;
  }
}
