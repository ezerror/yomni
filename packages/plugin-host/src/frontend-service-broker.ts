import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  ServiceBinding,
  ServiceCallScope,
  ServiceHandle,
} from "@anypal/contracts";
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
    timeoutMs: z.number().int().nonnegative().optional(),
    scope: z
      .object({
        projectId: z.string().min(1).max(200).optional(),
        sessionId: z.string().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
    binding: z
      .object({
        provider: z.string().min(1).max(160),
        service: z.string().min(1).max(200),
      })
      .strict()
      .optional(),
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
  handle(
    alias: string,
    binding?: ServiceBinding,
    scope?: ServiceCallScope,
  ): ServiceHandle | Promise<ServiceHandle>;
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
const callScope = (
  source: FrontendServiceSource,
  request: FrontendServiceCallRequest,
  signal: AbortSignal,
): ServiceCallScope => {
  const data = { ...source.scope, ...request.scope };
  return {
    ...(data.projectId === undefined ? {} : { projectId: data.projectId }),
    ...(data.sessionId === undefined ? {} : { sessionId: data.sessionId }),
    signal,
    ...(request.timeoutMs === undefined
      ? {}
      : { timeoutMs: request.timeoutMs }),
  };
};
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

/** Clone IPC adapter only. Admission, permissions, provider generations and cancellation stay in the runtime. */
export class FrontendServiceBroker {
  private readonly channels = new Map<string, Channel>();
  private readonly requests = new Map<
    symbol,
    { key: object; controller: AbortController }
  >();

  async call(
    source: FrontendServiceSource,
    request: FrontendServiceCallRequest,
  ): Promise<unknown> {
    source.signal.throwIfAborted();
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const scope = callScope(source, request, signal);
    const token = Symbol("frontend-service-call");
    this.requests.set(token, { key: source.key, controller });
    try {
      const handle = await raceAbort(
        () => source.handle(request.alias, request.binding, scope),
        signal,
      );
      signal.throwIfAborted();
      const result = await raceAbort(
        () => handle.call(request.method, clone(request.input), scope),
        signal,
      );
      signal.throwIfAborted();
      return result;
    } finally {
      this.requests.delete(token);
    }
  }

  async open(
    source: FrontendServiceSource,
    request: FrontendServiceOpenRequest,
  ): Promise<FrontendServiceChannel> {
    source.signal.throwIfAborted();
    const input = clone(request.input);
    const id = randomUUID();
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    const scope = callScope(source, request, signal);
    const token = Symbol("frontend-service-open");
    this.requests.set(token, { key: source.key, controller });
    try {
      const handle = await raceAbort(
        () => source.handle(request.alias, request.binding, scope),
        signal,
      );
      signal.throwIfAborted();
      const abort = () => this.stop(id);
      const channel: Channel = {
        source,
        controller,
        signal,
        pulling: false,
        detach: () => signal.removeEventListener("abort", abort),
        create: () =>
          request.kind === "stream"
            ? handle.stream(request.method, input, scope)
            : (async function* () {
                yield await handle.call(request.method, input, scope);
              })(),
      };
      // Registry subscriptions register synchronously. No next() is issued here.
      if (request.kind === "subscription")
        channel.iterator = handle.subscribe(request.method, scope);
      signal.addEventListener("abort", abort, { once: true });
      this.channels.set(id, channel);
      if (signal.aborted) this.stop(id);
      signal.throwIfAborted();
      return { id };
    } finally {
      this.requests.delete(token);
    }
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
      // source.handle admits clone transport only. The registry captured the
      // result/event at its real provider boundary; Electron IPC supplies the
      // process boundary, so another generic clone here adds no isolation.
      return { done: false, value: item.value };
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
    for (const request of this.requests.values())
      if (request.key === key)
        request.controller.abort(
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
