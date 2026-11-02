import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type {
  NetworkFetchPart,
  NetworkFetchRequest,
} from "@anypal/contracts/network-transport";
export * from "@anypal/contracts/network-transport";

/** Adapt one ordinary service handle to fetch without sending Request/Response objects. */
export function networkFetch(
  handle: ServiceHandle,
  scope?: ServiceCallScope,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const signal = scope?.signal
      ? AbortSignal.any([scope.signal, request.signal])
      : request.signal;
    signal.throwIfAborted();
    const value: NetworkFetchRequest = {
      url: request.url,
      method: request.method,
      headers: Array.from(request.headers),
      redirect: request.redirect,
      credentials: request.credentials,
      cache: request.cache,
      ...(request.body
        ? { body: new Uint8Array(await request.arrayBuffer()) }
        : {}),
    };
    const iterator = handle.stream("fetch", value, {
      ...scope,
      signal,
    });
    let closed = false;
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const close = async () => {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", abort);
      await iterator.return?.();
    };
    const abort = () => {
      bodyController?.error(signal.reason);
      void close().catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const first = await iterator.next();
      signal.throwIfAborted();
      if (first.done || (first.value as NetworkFetchPart).type !== "headers")
        throw new Error("Network response headers are unavailable");
      const headers = first.value as Extract<
        NetworkFetchPart,
        { type: "headers" }
      >;
      const empty =
        request.method === "HEAD" || [204, 205, 304].includes(headers.status);
      const body = empty
        ? null
        : new ReadableStream<Uint8Array>(
            {
              start(controller) {
                bodyController = controller;
              },
              async pull(controller) {
                try {
                  const part = await iterator.next();
                  if (part.done) {
                    await close();
                    controller.close();
                    return;
                  }
                  const value = part.value as NetworkFetchPart;
                  if (value.type !== "chunk")
                    throw new Error("Invalid network response chunk");
                  controller.enqueue(value.bytes);
                } catch (error) {
                  await close().catch(() => {});
                  controller.error(error);
                }
              },
              cancel: close,
            },
            { highWaterMark: 0 },
          );
      if (empty) await close();
      const response = new Response(body, {
        status: headers.status,
        statusText: headers.statusText,
        headers: headers.headers,
      });
      Object.defineProperties(response, {
        url: { value: headers.url },
        redirected: { value: headers.redirected },
      });
      return response;
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  };
}

/** Native/backend provider helper. The next body chunk is read only when pulled. */
export async function* streamNetworkResponse(
  request: NetworkFetchRequest,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
): AsyncGenerator<NetworkFetchPart> {
  const response = await transport(request.url, {
    method: request.method,
    headers: request.headers,
    signal,
    ...(request.body ? { body: new Uint8Array(request.body) } : {}),
    ...(request.redirect ? { redirect: request.redirect } : {}),
    ...(request.credentials ? { credentials: request.credentials } : {}),
    ...(request.cache ? { cache: request.cache } : {}),
  });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    yield {
      type: "headers",
      url: response.url || request.url,
      status: response.status,
      statusText: response.statusText,
      headers: Array.from(response.headers),
      redirected: response.redirected,
    };
    reader = response.body?.getReader();
    if (!reader) return;
    while (true) {
      const result = await reader.read();
      if (result.done) return;
      signal.throwIfAborted();
      yield { type: "chunk", bytes: result.value };
    }
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    } else await response.body?.cancel().catch(() => {});
  }
}
