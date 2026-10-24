/** A configured model that supports background OpenAI-compatible requests. */
export interface PluginBackgroundModel {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
}

/** A short-lived, host-owned endpoint. Release it when the consumer stops. */
export interface PluginBackgroundModelLease {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  release(): Promise<void>;
}

export interface PluginBackgroundModelsApi {
  list(): Promise<readonly PluginBackgroundModel[]>;
  lease(modelId: string): Promise<PluginBackgroundModelLease>;
}
