import type { ModelCatalogSnapshot } from "@anypal/contracts";
import {
  parseModelCatalog,
  validCatalogSnapshot,
  MODEL_CATALOG_URL,
} from "@anypal/model-catalog";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import bundled from "../../../resources/models/catalog.json";

export class ModelCatalogService {
  private snapshot: ModelCatalogSnapshot = bundled;
  private loaded = false;
  private pending: Promise<ModelCatalogSnapshot> | undefined;

  constructor(private readonly cachePath?: string) {}

  async list(): Promise<ModelCatalogSnapshot> {
    if (!this.loaded && this.cachePath) {
      try {
        const cached = await readJson<ModelCatalogSnapshot | null>(
          this.cachePath,
          null,
        );
        if (validCatalogSnapshot(cached)) this.snapshot = cached;
      } catch {
        /* A corrupt cache must not prevent offline startup. */
      }
    }
    this.loaded = true;
    return this.snapshot;
  }

  refresh(): Promise<ModelCatalogSnapshot> {
    if (this.pending) return this.pending;
    this.pending = this.fetch().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async fetch(): Promise<ModelCatalogSnapshot> {
    await this.list();
    const source = MODEL_CATALOG_URL;
    const models = await this.fetchModels(source);
    const snapshot = {
      source,
      updatedAt: new Date().toISOString(),
      models,
    };
    if (this.cachePath) await writeJson(this.cachePath, snapshot);
    this.snapshot = snapshot;
    return snapshot;
  }

  private async fetchModels(source: string) {
    const response = await fetch(source, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`Model catalog: HTTP ${response.status}`);
    return parseModelCatalog(await response.json());
  }
}
