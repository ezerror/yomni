import { AsyncLocalStorage } from "node:async_hooks";
import type { ServiceCallScope, ServiceHandle } from "@yomni/contracts";

export type ActivationStage =
  | "verify"
  | "load"
  | "storage"
  | "activate"
  | "register"
  | "presentation"
  | "dependency";
export type RuntimeObservation =
  | {
      kind: "plugin";
      owner: string;
      stage: ActivationStage;
      error: unknown;
      provider?: string | undefined;
    }
  | {
      kind: "call" | "stream" | "subscribe";
      owner: string;
      provider: string;
      contract: string;
      method: string;
      sessionId?: string | undefined;
      span: number;
      parent?: number | undefined;
      durationMs: number;
      error?: unknown;
    };

export type RuntimeObserver = (event: RuntimeObservation) => void;

export function observe(
  observer: RuntimeObserver | undefined,
  event: RuntimeObservation,
) {
  try {
    observer?.(event);
  } catch {
    // An optional observer must never change the original result.
  }
}

/** Observe only declared names, timing and exceptions. Never retain RPC data. */
export class ServiceObserver {
  private readonly chain = new AsyncLocalStorage<{
    span: number;
    sessionId?: string | undefined;
  }>();
  private sequence = 0;

  constructor(private readonly observer: RuntimeObserver) {}

  wrap(
    handle: ServiceHandle,
    owner: string,
    provider: string,
    contract: string,
    methods: ReadonlySet<string>,
    events: ReadonlySet<string>,
  ): ServiceHandle {
    const start = (
      kind: "call" | "stream" | "subscribe",
      key: string,
      scope?: ServiceCallScope,
    ) => {
      const parent = this.chain.getStore();
      const span = ++this.sequence;
      const sessionId = scope?.sessionId || parent?.sessionId;
      const context = { span, sessionId };
      const method = (kind === "subscribe" ? events : methods).has(key)
        ? key
        : "unknown";
      const began = performance.now();
      let finished = false;
      return {
        run: <T>(work: () => T) => this.chain.run(context, work),
        finish: (...failure: [] | [unknown]) => {
          if (finished) return;
          finished = true;
          if (scope?.signal?.aborted) return;
          observe(this.observer, {
            kind,
            owner,
            provider,
            contract,
            method,
            sessionId,
            span,
            parent: parent?.span,
            durationMs: Math.round(performance.now() - began),
            ...(failure.length ? { error: failure[0] } : {}),
          });
        },
      };
    };
    const channel = (
      kind: "stream" | "subscribe",
      key: string,
      scope: ServiceCallScope | undefined,
      open: () => AsyncIterableIterator<unknown>,
    ): AsyncIterableIterator<unknown> => {
      const span = start(kind, key, scope);
      let source: AsyncIterableIterator<unknown>;
      try {
        source = span.run(open);
      } catch (error) {
        span.finish(error);
        throw error;
      }
      const pull = async (action: () => Promise<IteratorResult<unknown>>) => {
        try {
          const item = await span.run(action);
          if (item.done) span.finish();
          return item;
        } catch (error) {
          span.finish(error);
          throw error;
        }
      };
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: (...args) => pull(() => source.next(...args)),
        ...(source.return
          ? { return: (value?: unknown) => pull(() => source.return!(value)) }
          : {}),
        ...(source.throw
          ? { throw: (error?: unknown) => source.throw!(error) }
          : {}),
      };
    };
    return {
      apiVersion: handle.apiVersion,
      call: async (method, input, scope) => {
        const span = start("call", method, scope);
        try {
          const result = await span.run(() =>
            handle.call(method, input, scope),
          );
          span.finish();
          return result;
        } catch (error) {
          span.finish(error);
          throw error;
        }
      },
      stream: (method, input, scope) =>
        channel("stream", method, scope, () =>
          handle.stream(method, input, scope),
        ),
      subscribe: (event, scope) =>
        channel("subscribe", event, scope, () =>
          handle.subscribe(event, scope),
        ),
    };
  }
}
