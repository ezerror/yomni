import { net } from "electron";
import { Readable } from "node:stream";

/** Return the first HTTP response so the caller can validate the next URL. */
export function fetchManualRedirect(
  input: Request,
  credentials?: RequestCredentials,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal } = input;
    signal.throwIfAborted();
    const origin = input.headers.get("origin");
    const headers = new Headers(input.headers);
    if (
      credentials &&
      (input.mode !== "cors" || origin) &&
      !headers.has("Sec-Fetch-Mode")
    )
      headers.set("Sec-Fetch-Mode", input.mode);
    const request = net.request({
      url: input.url,
      method: input.method,
      headers: Object.fromEntries(headers),
      redirect: "manual",
      cache: input.cache,
      referrerPolicy: input.referrerPolicy,
      ...(origin ? { origin } : {}),
      // Electron fetch treats same-origin without an origin as include.
      ...(credentials
        ? {
            credentials:
              credentials === "same-origin" && !origin
                ? "include"
                : credentials,
          }
        : { useSessionCookies: false }),
    });
    let stream: Readable | undefined;
    const cleanup = () => signal.removeEventListener("abort", abort);
    const abort = () => {
      cleanup();
      stream?.destroy(signal.reason);
      request.abort();
      reject(signal.reason);
    };
    const fail = (error: Error) => {
      cleanup();
      stream?.destroy(error);
      reject(error);
    };
    const respond = (body: ReadableStream | null, init: ResponseInit) => {
      const response = new Response(body, init);
      Object.defineProperty(response, "url", { value: input.url });
      resolve(response);
    };
    signal.addEventListener("abort", abort, { once: true });
    request.on("error", fail);
    if (!credentials) request.on("login", (_info, callback) => callback());
    request.once("redirect", (status, _method, _url, headers) => {
      cleanup();
      try {
        respond(null, { status, headers: responseHeaders(headers) });
      } catch (error) {
        reject(error);
      } finally {
        request.abort();
      }
    });
    request.once("response", (incoming) => {
      // Electron supplies a Node readable, although its declaration lists only the events.
      const response = incoming as unknown as Readable;
      response.once("end", cleanup);
      response.once("close", () => {
        cleanup();
        if (!response.readableEnded) request.abort();
      });
      const { statusCode: status, statusMessage: statusText } = incoming;
      const empty = input.method === "HEAD" || [204, 205, 304].includes(status);
      try {
        const headers = responseHeaders(incoming.headers);
        if (empty) {
          response.once("error", fail);
          response.resume();
          respond(null, { status, statusText, headers });
        } else {
          stream = response;
          const body = Readable.toWeb(response, {
            strategy: {
              highWaterMark: response.readableHighWaterMark,
              size: (chunk: Uint8Array) => chunk.byteLength,
            },
          }) as unknown as ReadableStream<Uint8Array>;
          respond(body, { status, statusText, headers });
        }
      } catch (error) {
        cleanup();
        request.abort();
        reject(error);
      }
    });
    request.end();
  });
}

function responseHeaders(raw: Record<string, string | string[] | undefined>) {
  const headers = new Headers();
  for (const [name, values] of Object.entries(raw)) {
    if (values === undefined) continue;
    for (const value of Array.isArray(values) ? values : [values])
      headers.append(name, value);
  }
  return headers;
}
