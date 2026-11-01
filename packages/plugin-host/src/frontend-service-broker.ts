import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts";
import type {
  FrontendServiceCallRequest,
  FrontendServiceOpenRequest,
  FrontendServiceChannel,
  FrontendServiceChunk,
} from "@anypal/contracts/frontend-services";
import { raceAbort, ServiceError } from "./service-channel";

export const frontendServiceCallSchema = z
  .object({
    alias: z.string().min(1).max(120),
    method: z.string().min(1).max(120),
    input: z.unknown().optional(),
    timeoutMs: z.number().int().positive().max(1_800_000).optional(),
  })
  .strict();
export const frontendServiceOpenSchema = frontendServiceCallSchema
  .extend({
    kind: z.enum(["call", "stream", "subscription"]),
  })
  .strict();
export const frontendServiceChannelSchema = z
  .object({ id: z.string().uuid() })
  .strict();

export interface FrontendServiceSource {
  /** An actual host-owned page or token record, never a renderer-supplied ID. */
  readonly key: object;
  readonly signal: AbortSignal;
  readonly scope: Pick<ServiceCallScope, "projectId" | "sessionId">;
  /** Must admit clone transport only, then use the runtime's ordinary serviceHandle. */
  handle(alias: string): ServiceHandle;
}
interface Channel {
  readonly source: FrontendServiceSource;
  readonly controller: AbortController;
  readonly signal: AbortSignal;
  readonly detach: () => void;
  readonly create: () => AsyncIterator<unknown>;
  iterator?: AsyncIterator<unknown>;
  pulling: boolean;
}
const clone = (value: unknown) => {
  try {
    return structuredClone(value);
  } catch {
    throw new ServiceError(
      "SERIALIZATION",
      "Frontend service data must be structured-cloneable",
    );
  }
};

/** Clone IPC adapter only. Admission, permissions, provider generations and budgets stay in the runtime. */
export class FrontendServiceBroker {
  private readonly channels = new Map<string, Channel>();
  private readonly calls = new Map<
    symbol,
    { key: object; controller: AbortController }
  >();

  async call(
    source: FrontendServiceSource,
    request: FrontendServiceCallRequest,
  ): Promise<unknown> {
    source.signal.throwIfAborted();
    const handle = source.handle(request.alias);
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const token = Symbol("frontend-service-call");
    this.calls.set(token, { key: source.key, controller });
    try {
      const result = await raceAbort(
        () =>
          handle.call(request.method, clone(request.input), {
            ...source.scope,
            signal,
            ...(request.timeoutMs === undefined
              ? {}
              : { timeoutMs: request.timeoutMs }),
          }),
        signal,
      );
      signal.throwIfAborted();
      return clone(result);
    } finally {
      this.calls.delete(token);
    }
  }

  open(
    source: FrontendServiceSource,
    request: FrontendServiceOpenRequest,
  ): FrontendServiceChannel {
    source.signal.throwIfAborted();
    const handle = source.handle(request.alias);
    const input = clone(request.input);
    const id = randomUUID();
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const scope: ServiceCallScope = {
      ...source.scope,
      signal,
      ...(request.timeoutMs === undefined
        ? {}
        : { timeoutMs: request.timeoutMs }),
    };
    const abort = () => this.stop(id);
    const channel: Channel = {
      source,
      controller,
      signal,
      pulling: false,
      detach: () => source.signal.removeEventListener("abort", abort),
      create: () =>
        request.kind === "stream"
          ? handle.stream(request.method, input, scope)
          : (async function* () {
              yield await handle.call(request.method, input, scope);
            })(),
    };
    // Registry subscriptions register synchronously and retain their existing
    // bounded event buffer. No next() is issued here, for either kind.
    if (request.kind === "subscription")
      channel.iterator = handle.subscribe(request.method, scope);
    source.signal.addEventListener("abort", abort, { once: true });
    this.channels.set(id, channel);
    if (source.signal.aborted) this.stop(id);
    source.signal.throwIfAborted();
    return { id };
  }

  async next(
    source: FrontendServiceSource,
    id: string,
  ): Promise<FrontendServiceChunk> {
    const channel = this.owned(source, id);
    if (channel.pulling)
      throw new ServiceError(
        "CONCURRENT_PULL",
        "Only one frontend service pull may be pending",
      );
    channel.pulling = true;
    try {
      channel.iterator ??= channel.create();
      const item = await raceAbort(
        () => channel.iterator!.next(),
        channel.signal,
      );
      this.owned(source, id);
      if (item.done) {
        this.stop(id);
        return { done: true };
      }
      return { done: false, value: clone(item.value) };
    } catch (error) {
      this.stop(id);
      throw error;
    } finally {
      channel.pulling = false;
    }
  }

  close(source: FrontendServiceSource, id: string): void {
    const channel = this.channels.get(id);
    if (!channel) return;
    this.owned(source, id);
    this.stop(id);
  }
  revoke(key: object): void {
    for (const [id, channel] of this.channels)
      if (channel.source.key === key) this.stop(id);
    for (const call of this.calls.values())
      if (call.key === key)
        call.controller.abort(
          new ServiceError("CANCELLED", "Frontend service source revoked"),
        );
  }
  private owned(source: FrontendServiceSource, id: string): Channel {
    source.signal.throwIfAborted();
    const channel = this.channels.get(id);
    if (
      !channel ||
      channel.source.key !== source.key ||
      channel.source.scope.projectId !== source.scope.projectId ||
      channel.source.scope.sessionId !== source.scope.sessionId
    )
      throw new ServiceError(
        "UNAVAILABLE",
        "Frontend service channel unavailable",
      );
    channel.signal.throwIfAborted();
    return channel;
  }
  private stop(id: string): void {
    const channel = this.channels.get(id);
    if (!channel) return;
    this.channels.delete(id);
    channel.detach();
    channel.controller.abort(
      new ServiceError("CANCELLED", "Frontend service channel closed"),
    );
    try {
      void Promise.resolve(channel.iterator?.return?.()).catch(() => {});
    } catch {
      /* A non-cooperating iterator cannot retain a page. */
    }
  }
}
