import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** A single-use, loopback-only receiver. Supabase owns provider OAuth state; Yomni binds its redirect too. */
export async function oauthCallback(port: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = `/auth/callback/${randomBytes(32).toString("hex")}`;
  let accept!: (code: string) => void;
  let reject!: (error: Error) => void;
  let consumed = false;
  const code = new Promise<string>((resolve, fail) => {
    accept = resolve;
    reject = fail;
  });
  // Observe rejection even if opening the browser fails before awaiting the code.
  void code.catch(() => {});
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    response.setHeader("Content-Type", "text/plain; charset=utf-8");
    let url: URL;
    try {
      url = new URL(request.url ?? "", "http://127.0.0.1");
    } catch {
      response.writeHead(400).end();
      return;
    }
    const expectedHost = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (
      request.method !== "GET" ||
      request.headers.host !== expectedHost ||
      url.pathname !== path ||
      url.origin !== "http://127.0.0.1" ||
      consumed ||
      signal.aborted
    ) {
      response.writeHead(404).end();
      return;
    }
    if (url.searchParams.has("error")) {
      consumed = true;
      response
        .writeHead(400)
        .end("Sign-in was not completed. Return to Yomni and try again.");
      reject(new Error("account.oauthFailed"));
      return;
    }
    const values = url.searchParams.getAll("code");
    if (values.length !== 1 || !values[0] || values[0].length > 4096) {
      response.writeHead(400).end();
      return;
    }
    consumed = true;
    response.end("Sign-in received. Return to Yomni to finish.");
    accept(values[0]);
  });
  const abort = () => {
    reject(new Error("account.cancelled"));
    server.closeAllConnections();
    server.close();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await new Promise<void>((resolve, fail) => {
      server.once("error", fail);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", fail);
        resolve();
      });
    });
    signal.throwIfAborted();
  } catch {
    signal.removeEventListener("abort", abort);
    server.closeAllConnections();
    server.close();
    throw new Error(
      signal.aborted ? "account.cancelled" : "account.callbackUnavailable",
    );
  }
  return {
    redirectTo: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
    code,
    async close() {
      signal.removeEventListener("abort", abort);
      reject(new Error("account.cancelled"));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
