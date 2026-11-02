import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type { LocalEmbeddingModel } from "@anypal/contracts/local-embeddings";
export interface LocalEmbeddingsClientHandles {
  readonly catalog?: ServiceHandle;
  readonly operations?: ServiceHandle;
  readonly inference?: ServiceHandle;
}
export class LocalEmbeddingsClient {
  constructor(
    private readonly handles: LocalEmbeddingsClientHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  private async call<T>(
    alias: keyof LocalEmbeddingsClientHandles,
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable a local embedding provider and connect its declared service alias",
      );
    const signals = [this.scope?.signal, signal].filter(
      (value): value is AbortSignal => !!value,
    );
    return handle.call(method, input, {
      ...this.scope,
      ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
    }) as Promise<T>;
  }
  list(): Promise<readonly LocalEmbeddingModel[]> {
    return this.call("catalog", "list", {});
  }
  install(model: string): Promise<void> {
    return this.call("operations", "install", { model });
  }
  setEnabled(model: string, enabled: boolean): Promise<void> {
    return this.call("operations", "setEnabled", { model, enabled });
  }
  embed(
    model: string,
    texts: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly (readonly number[])[]> {
    return this.call("inference", "embed", { model, texts }, signal);
  }
}
