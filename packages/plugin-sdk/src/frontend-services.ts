import type {
  ServiceBinding,
  ServiceCallScope,
  ServiceHandle,
} from "@anypal/contracts/plugin";
import type {
  FrontendServiceTransport,
  FrontendServiceOpenRequest,
  FrontendServiceChannel,
  FrontendServiceOptions,
} from "@anypal/contracts/frontend-services";
export type * from "@anypal/contracts/frontend-services";
import { abortable } from "./abort";

/** Shared by opaque page preloads, trusted panels and a future root frontend. */
export function createFrontendServiceTransport(
  invoke: (
    operation: "call" | "open" | "next" | "close",
    input: unknown,
  ) => Promise<unknown>,
): FrontendServiceTransport {
  return {
    call: async <T>(
      alias: string,
      method: string,
      input: unknown,
      options?: FrontendServiceOptions,
    ) => (await invoke("call", { alias, method, input, ...options })) as T,
    open: async (request) =>
      (await invoke("open", request)) as FrontendServiceChannel,
    next: async (id) =>
      (await invoke("next", {
        id,
      })) as import("@anypal/contracts/frontend-services").FrontendServiceChunk,
    close: async (id) => {
      await invoke("close", { id });
    },
  };
}

/** Reconstruct iterator behavior locally; IPC carries only cloneable channel data. */
export function createFrontendServiceHandle(
  transport: FrontendServiceTransport,
  alias: string,
  apiVersion = 1,
  binding?: ServiceBinding,
): ServiceHandle {
  const registrations = new Set<Promise<void>>();
  const options = (scope?: ServiceCallScope): FrontendServiceOptions => {
    scope?.signal?.throwIfAborted();
    const data = {
      ...(scope && Object.hasOwn(scope, "projectId")
        ? { projectId: scope.projectId }
        : {}),
      ...(scope && Object.hasOwn(scope, "sessionId")
        ? { sessionId: scope.sessionId }
        : {}),
    };
    return {
      ...(Object.keys(data).length ? { scope: data } : {}),
      ...(binding ? { binding } : {}),
      ...(scope?.timeoutMs === undefined ? {} : { timeoutMs: scope.timeoutMs }),
    };
  };
  const iterator = (
    kind: FrontendServiceOpenRequest["kind"],
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<unknown> => {
    const request: FrontendServiceOpenRequest = {
      kind,
      alias,
      method,
      input,
      ...options(scope),
    };
    let opened: Promise<FrontendServiceChannel> | undefined;
    let closed = false,
      pulling = false;
    let failure: unknown;
    let registration: Promise<void> | undefined;
    const closure = new AbortController();
    const signal = scope?.signal
      ? AbortSignal.any([scope.signal, closure.signal])
      : closure.signal;
    const start = () => (opened ??= (async () => transport.open(request))());
    const wait = <T>(pending: Promise<T>) => abortable(pending, signal);
    const close = async () => {
      if (closed) return;
      closed = true;
      closure.abort();
      scope?.signal?.removeEventListener("abort", abort);
      if (registration) registrations.delete(registration);
      if (opened)
        // Local cancellation cannot wait for provider activation or registration.
        // Its eventual channel still belongs to this iterator and must be closed.
        void opened
          .then(
            (channel) => transport.close(channel.id),
            () => {},
          )
          .catch(() => {});
    };
    const abort = () => {
      failure = scope?.signal?.reason ?? new Error("Service call aborted");
      void close();
    };
    scope?.signal?.addEventListener("abort", abort, { once: true });
    if (kind === "subscription") {
      registration = wait(start()).then(
        () => {},
        (error) => {
          if (!closed) throw error;
        },
      );
      registrations.add(registration);
      const pending = registration;
      registration.then(
        () => registrations.delete(pending),
        () => registrations.delete(pending),
      );
      // Keep registration failures observable by next() without unhandled rejections.
      void registration.catch(() => {});
    }
    return {
      [Symbol.asyncIterator]() {
        return this;
      },
      async next() {
        if (failure) throw failure;
        if (closed) return { done: true, value: undefined };
        if (pulling)
          throw new Error("Only one frontend service pull may be pending");
        pulling = true;
        try {
          const channel = await wait(start());
          if (failure) throw failure;
          if (closed) return { done: true, value: undefined };
          const item = await wait(transport.next(channel.id));
          if (failure) throw failure;
          if (closed) return { done: true, value: undefined };
          if (item.done) {
            await close();
            return { done: true, value: undefined };
          }
          return { done: false, value: item.value };
        } catch (error) {
          const returned = closed && !failure;
          await close();
          if (returned) return { done: true, value: undefined };
          throw error;
        } finally {
          pulling = false;
        }
      },
      async return() {
        await close();
        return { done: true, value: undefined };
      },
      async throw(error) {
        await close();
        throw error;
      },
    };
  };
  return {
    apiVersion,
    async call(method, input, scope) {
      const config = options(scope);
      // A subscribe followed by snapshot cannot overtake its registration IPC.
      const registered = Promise.all([...registrations]);
      await (scope?.signal ? abortable(registered, scope.signal) : registered);
      scope?.signal?.throwIfAborted();
      if (!scope?.signal) return transport.call(alias, method, input, config);
      const result = iterator("call", method, input, scope);
      try {
        const item = await result.next();
        if (item.done)
          throw new Error("Frontend service call ended without a result");
        return item.value;
      } finally {
        await result.return?.();
      }
    },
    stream: (method, input, scope) => iterator("stream", method, input, scope),
    subscribe: (event, scope) =>
      iterator("subscription", event, undefined, scope),
  };
}
