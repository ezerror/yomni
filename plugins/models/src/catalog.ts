import type { ModelCatalogSnapshot } from "@anypal/contracts/model-profiles";
import {
  parseModelCatalog,
  validCatalogSnapshot,
  MODEL_CATALOG_URL,
} from "@anypal/model-catalog";
import bundled from "../resources/catalog.json";
import { readJson, writeJson } from "./atomic-json";

/** The model owner owns both its offline seed and refreshed catalog cache. */
export class ModelCatalog {
  private snapshot: ModelCatalogSnapshot = bundled;
  private loaded: Promise<void> | undefined;
  private pending: Promise<ModelCatalogSnapshot> | undefined;
  constructor(
    private readonly path: string,
    private readonly signal: AbortSignal,
  ) {}

  async list(): Promise<ModelCatalogSnapshot> {
    await (this.loaded ??= (async () => {
      try {
        const cached = await readJson<unknown>(this.path, null);
        if (validCatalogSnapshot(cached)) this.snapshot = cached;
      } catch {
        // Catalog cache corruption must preserve offline profile configuration.
      }
    })());
    return this.snapshot;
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
