import { net } from "electron";

/** Chromium transport with explicit redirect handling and no session cookies. */
export const marketFetch: typeof fetch = (input, init) =>
  new Promise((resolve, reject) => {
    const request = net.request({
      url: String(input),
      redirect: "manual",
      useSessionCookies: false,
    });
    let settled = false;
    const signal = init?.signal;
    const abort = () => {
      request.abort();
      reject(signal?.reason ?? new Error("Download cancelled"));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    request.on("close", () => signal?.removeEventListener("abort", abort));
    request.on("error", reject);
    request.on("login", (_info, callback) => callback());
    new Headers(init?.headers).forEach((value, key) =>
      request.setHeader(key, value),
    );
    request.on("redirect", (status, _method, url) => {
      settled = true;
      resolve(new Response(null, { status, headers: { location: url } }));
      request.abort();
    });
    request.on("response", (response) => {
      if (settled) return;
      const headers = new Headers();
      for (const [key, value] of Object.entries(response.headers)) {
        if (value !== undefined)
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      let closed = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          response.on("data", (chunk: Buffer) => {
            if (!closed) controller.enqueue(chunk);
          });
          response.on("end", () => {
            if (!closed) {
              closed = true;
              controller.close();
            }
          });
          response.on("error", (error: Error) => controller.error(error));
          response.on("aborted", () =>
            controller.error(new Error("Download interrupted")),
          );
        },
        cancel() {
          closed = true;
          request.abort();
        },
      });
      resolve(new Response(body, { status: response.statusCode, headers }));
    });
    request.end();
  });
