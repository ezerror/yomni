import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import type { ModelWorkerTransportLease } from "@yomni/contracts/model-background-transport";
import {
  ModelLimitError,
  ModelRequestFailedError,
  modelConnectionError,
} from "@yomni/contracts/model-inference";
import type {
  ModelProtocol,
  ReasoningEffort,
} from "@yomni/contracts/model-profiles";
import {
  decodeHarnessRequest,
  UnsupportedHarnessRequest,
  type HarnessProtocol,
} from "./harness-request";
import { HarnessReplay } from "./harness-replay";
import { sendHarnessResponse } from "./harness-response";
import type { ModelAdapter } from "./types";

const REQUEST_LIMIT = 8 * 1024 * 1024;
export const workerRequest = z
  .object({
    profileId: z.string().min(1),
    model: z.string().min(1),
    lifetime: z.instanceof(AbortSignal).optional(),
    protocol: z.enum(["openai-responses", "anthropic-messages"]).optional(),
    reasoningEffort: z
      .enum([
        "none",
        "default",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ])
      .optional(),
  })
  .strict();

interface Connection {
  profileId: string;
  model: string;
  protocol?: HarnessProtocol | undefined;
  reasoningEffort?: ReasoningEffort | undefined;
}

interface Projection {
  upstreamProtocol: ModelProtocol;
  maxOutputTokens?: number | undefined;
  adapter(input: {
    reasoningEffort: ReasoningEffort;
    extraBody?: Readonly<Record<string, unknown>>;
    maxOutputTokens?: number;
    signal: AbortSignal;
  }): Promise<ModelAdapter>;
}

interface Passthrough {
  countTokens?: boolean;
  nativeToolRoutes?: Partial<
    Record<
      WorkerNativeToolPath,
      (
        body: Record<string, unknown>,
        headers: IncomingMessage["headers"],
        signal: AbortSignal,
      ) => Promise<Response>
    >
  >;
  send(
    body: Record<string, unknown>,
    headers: IncomingMessage["headers"],
    countTokens: boolean,
    signal: AbortSignal,
  ): Promise<Response>;
}

export type WorkerNativeToolPath =
  | "/alpha/search"
  | "/images/generations"
  | "/images/edits";

/** A lease owns its loopback server, secret, and all connected upstream requests. */
export class WorkerEndpoints {
  private readonly leases = new Set<ModelWorkerTransportLease>();

  async open(
    connection: Connection,
    route: Projection | Passthrough,
    owner: AbortSignal,
    setup: AbortSignal,
  ): Promise<ModelWorkerTransportLease> {
    const controller = new AbortController();
    const lifetime = AbortSignal.any([owner, controller.signal]);
    const establishing = AbortSignal.any([lifetime, setup]);
    establishing.throwIfAborted();
    const replay = new HarnessReplay();
    const token = randomBytes(32).toString("hex");
    const requests = new Set<Promise<void>>();
    const server = createServer((request, response) => {
      const pending = forward(
        request,
        response,
        connection,
        route,
        token,
        lifetime,
        replay,
      );
      requests.add(pending);
      void pending.finally(() => requests.delete(pending)).catch(() => {});
    });
    server.on("error", () => {});
    let releasing: Promise<void> | undefined;
    const release = (): Promise<void> =>
      (releasing ??= Promise.resolve().then(async () => {
        controller.abort(new Error("Worker transport lease released"));
        lifetime.removeEventListener("abort", onAbort);
        this.leases.delete(lease);
        const closed = new Promise<void>((resolve) =>
          server.close(() => resolve()),
        );
        server.closeAllConnections();
        await closed;
        await Promise.allSettled([...requests]);
      }));
    const onAbort = () => void release();
    const tools =
      connection.protocol === "openai-responses" && "send" in route
        ? route.nativeToolRoutes
        : undefined;
    const lease: ModelWorkerTransportLease = {
      baseUrl: "",
      apiKey: token,
      model: connection.model,
      ...(tools
        ? {
            nativeTools: {
              webSearch: Boolean(tools["/alpha/search"]),
              imageGeneration: Boolean(
                tools["/images/generations"] && tools["/images/edits"],
              ),
            },
          }
        : {}),
      signal: lifetime,
      release,
    };
    const cancelSetup = () => controller.abort(setup.reason);
    setup.addEventListener("abort", cancelSetup, { once: true });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      establishing.throwIfAborted();
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Worker model endpoint could not start; retry");
      this.leases.add(lease);
      lifetime.addEventListener("abort", onAbort, { once: true });
      return { ...lease, baseUrl: `http://127.0.0.1:${address.port}/v1` };
    } catch (error) {
      await release();
      throw error;
    } finally {
      setup.removeEventListener("abort", cancelSetup);
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.leases].map((lease) => lease.release()));
  }
}

async function forward(
  request: IncomingMessage,
  response: ServerResponse,
  connection: Connection,
  route: Projection | Passthrough,
  token: string,
  lifetime: AbortSignal,
  replay: HarnessReplay,
): Promise<void> {
  const { protocol, model } = connection;
  if (
    lifetime.aborted ||
    (request.headers.authorization !== `Bearer ${token}` &&
      !(
        protocol === "anthropic-messages" &&
        request.headers["x-api-key"] === token
      ))
  ) {
    response.writeHead(401).end();
    return;
  }
  const path = (request.url ?? "").split("?")[0]?.replace(/^\/v1\//, "/");
  const countTokens =
    "send" in route &&
    route.countTokens === true &&
    path === "/messages/count_tokens";
  const nativeTool =
    protocol === "openai-responses" &&
    "send" in route &&
    (path === "/alpha/search" ||
      path === "/images/generations" ||
      path === "/images/edits")
      ? route.nativeToolRoutes?.[path]
      : undefined;
  const expected =
    protocol === "anthropic-messages"
      ? "/messages"
      : protocol === "openai-responses"
        ? "/responses"
        : "/chat/completions";
  if (
    request.method !== "POST" ||
    (path !== expected && !countTokens && !nativeTool)
  ) {
    response.writeHead(404).end();
    return;
  }
  const disconnected = new AbortController();
  const onClose = () => disconnected.abort();
  response.once("close", onClose);
  const signal = AbortSignal.any([
    lifetime,
    disconnected.signal,
    AbortSignal.timeout(600000),
  ]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > REQUEST_LIMIT) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(bytes);
    }
    let body: Record<string, unknown>;
    try {
      body = z
        .record(z.unknown())
        .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    } catch {
      throw new UnsupportedHarnessRequest("Send a JSON model request");
    }
    if (!nativeTool || path === "/alpha/search") body.model = model;
    if ("adapter" in route && protocol) {
      const decoded = decodeHarnessRequest(
        body,
        protocol,
        route.upstreamProtocol,
      );
      const reasoningEffort =
        connection.reasoningEffort === undefined ||
        connection.reasoningEffort === "default"
          ? decoded.reasoningEffort
          : connection.reasoningEffort;
      const cap = Math.min(
        decoded.maxOutputTokens ?? Infinity,
        route.maxOutputTokens ?? Infinity,
      );
      const limit = Number.isFinite(cap) ? { maxOutputTokens: cap } : {};
      const adapter = await route.adapter({
        reasoningEffort,
        extraBody: decoded.extraBody,
        signal,
        ...limit,
      });
      const stream = adapter.stream({
        profileId: connection.profileId,
        model,
        signal,
        reasoningEffort,
        messages: replay.restore(decoded.messages),
        tools: decoded.tools,
        ...limit,
        recovery: { request: async () => false },
      });
      await sendHarnessResponse(
        response,
        protocol,
        model,
        body.stream === true,
        decoded.identities,
        replay.capture(stream),
        signal,
      );
      return;
    }
    if (!("send" in route))
      throw new UnsupportedHarnessRequest("Choose a native model protocol");
    const result = nativeTool
      ? await nativeTool(body, request.headers, signal)
      : await route.send(body, request.headers, countTokens, signal);
    const imageRequestId = nativeTool
      ? result.headers.get("x-codex-imagegen-request-id")
      : null;
    response.writeHead(result.status, {
      "content-type": result.headers.get("content-type") ?? "application/json",
      ...(imageRequestId
        ? { "x-codex-imagegen-request-id": imageRequestId }
        : {}),
    });
    reader = result.body?.getReader();
    if (reader)
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (!response.write(next.value))
          await once(response, "drain", { signal });
      }
    response.end();
  } catch (error) {
    if (response.destroyed) return;
    const unsupported = error instanceof UnsupportedHarnessRequest;
    const upstreamStatus =
      error instanceof ModelRequestFailedError ? error.httpStatus : undefined;
    const status =
      unsupported ||
      (error instanceof ModelLimitError && error.kind === "context")
        ? 400
        : upstreamStatus !== undefined &&
            upstreamStatus >= 400 &&
            upstreamStatus <= 599
          ? upstreamStatus
          : 502;
    const code =
      "adapter" in route || upstreamStatus !== undefined
        ? modelConnectionError(status)
        : undefined;
    if (!response.headersSent)
      response.writeHead(status, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        ...(protocol === "anthropic-messages" ? { type: "error" } : {}),
        error: {
          type: status < 500 ? "invalid_request_error" : "api_error",
          ...(code ? { code } : {}),
          message: unsupported
            ? code
              ? `${code}: ${error.message}`
              : error.message
            : (code ??
              "Model request did not finish; check the selected model connection"),
        },
      }),
    );
  } finally {
    await reader?.cancel().catch(() => {});
    response.off("close", onClose);
  }
}
