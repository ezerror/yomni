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
  /** Models explicitly enabled for embeddings in model settings. */
  listEmbeddings(): Promise<readonly PluginBackgroundModel[]>;
  /** Vectorize texts without exposing provider credentials to the plugin. */
  embed(
    modelId: string,
    texts: readonly string[],
  ): Promise<readonly (readonly number[])[]>;
}
