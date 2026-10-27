import type { ModelCatalogSnapshot } from "@anypal/contracts";
import {
  parseModelCatalog,
  validCatalogSnapshot,
  MODEL_CATALOG_URL,
  LEGACY_MODEL_CATALOG_URL,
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
        if (validCatalogSnapshot(cached)) {
          const bundledModels = new Map(
            bundled.models.map((m) => [
              JSON.stringify([m.providerId, m.id]),
              m,
            ]),
          );
          this.snapshot = {
            ...cached,
            models: cached.models.map((m) => ({
              ...bundledModels.get(JSON.stringify([m.providerId, m.id])),
              ...m,
            })),
          };
        }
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
    let source = MODEL_CATALOG_URL;
    let models;
    try {
      models = await this.fetchModels(source);
    } catch {
      source = LEGACY_MODEL_CATALOG_URL;
      const previousModels = new Map(
        this.snapshot.models.map((m) => [
          JSON.stringify([m.providerId, m.id]),
          m,
        ]),
      );
      models = (await this.fetchModels(source)).map((model) => ({
        ...previousModels.get(JSON.stringify([model.providerId, model.id])),
        ...model,
      }));
    }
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
