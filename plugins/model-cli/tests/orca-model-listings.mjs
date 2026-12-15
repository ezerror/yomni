import { ModelListings } from "../src/model-listings.ts";

// Orca's fixture supplies a fingerprint and labelled models. Each instance
// covers one adapter; all scheduling, retirement and merging run in Yomni.
const scope = id => ({id, executable:"fixture", authentication:"cli"});
export class AgentModelCatalogStore {
  constructor({now}) { this.catalog = new ModelListings(now); }
  recordSuccess(id, _agent, {models}, source) {
    this.catalog.observe(scope(id), source === "live")(models);
  }
  get(id) { return {models: this.catalog.models(scope(id)) ?? []}; }
  shouldRefresh(id) { return this.catalog.due(scope(id)); }
  forgetSeenRows(ids) { for (const id of ids) this.catalog.forget(id); }
  retirementRevision() { return this.catalog.revision; }
  relistScope(id) { this.catalog.request(scope(id)); }
  isListing(id) { return this.catalog.listing(scope(id)); }
  async refresh(id, _agent, read) {
    try {
      return await this.catalog.refresh(scope(id),async () => ({
        connected:true, account:{state:"connected"}, models:(await read()).models,
      }));
    } catch (error) {
      // The reference API represents an unavailable or retired lookup as
      // a missing result. Keep unexpected errors visible to the runner.
      if (!/CLI account changed|agy models failed/.test(error.message)) throw error;
    }
  }
}
