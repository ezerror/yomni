import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  PluginBackgroundModel,
  PluginTextModel,
  PluginTextCompletionRequest,
  PluginTextCompletionResult,
  ModelWorkerTransportLease,
} from "@anypal/contracts/background-models";

export interface BackgroundModelsClientHandles {
  readonly catalog?: ServiceHandle | undefined;
  readonly inference?: ServiceHandle | undefined;
  readonly workers?: ServiceHandle | undefined;
}
/** A data/service client; transport construction and credentials belong to providers. */
export class BackgroundModelsClient {
  constructor(
    private readonly handles: BackgroundModelsClientHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  private async call<T>(
    alias: keyof BackgroundModelsClientHandles,
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable a background model service and connect its declared service alias",
      );
    const signals = [this.scope?.signal, signal].filter(
      (value): value is AbortSignal => !!value,
    );
    return handle.call(method, input, {
      ...this.scope,
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    }) as Promise<T>;
  }
  list(): Promise<readonly PluginBackgroundModel[]> {
    return this.call("catalog", "list", {});
  }
  listTextModels(): Promise<readonly PluginTextModel[]> {
    return this.call("catalog", "listTextModels", {});
  }
  listEmbeddings(): Promise<readonly PluginBackgroundModel[]> {
    return this.call("catalog", "listEmbeddings", {});
  }
  complete(
    request: PluginTextCompletionRequest,
    signal?: AbortSignal,
  ): Promise<PluginTextCompletionResult> {
    return this.call("inference", "complete", request, signal);
  }
  embed(
    modelId: string,
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly (readonly number[])[]> {
    return this.call("inference", "embed", { modelId, texts }, signal);
  }
  lease(
    modelId: string,
    signal?: AbortSignal,
  ): Promise<ModelWorkerTransportLease> {
    return this.call("workers", "lease", { modelId }, signal);
  }
}
