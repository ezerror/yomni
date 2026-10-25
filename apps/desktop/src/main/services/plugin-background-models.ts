import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { resolveHeaderVariables } from "@anypal/model-catalog";
import type {
  PluginBackgroundModel,
  PluginBackgroundModelLease,
} from "@anypal/contracts";
import type { ModelProfileService } from "./model-profile-service";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/** Keeps model credentials in the host while a plugin-owned worker uses an API endpoint. */
export class PluginBackgroundModels {
  constructor(private readonly models: ModelProfileService) {}

  async list(): Promise<readonly PluginBackgroundModel[]> {
    const profiles = await this.models.list();
    return profiles
      .filter(
        (profile) =>
          profile.enabled &&
          profile.protocol === "openai-chat" &&
          (!profile.connection || profile.connection.kind === "api"),
      )
      .flatMap((profile) =>
        profile.models.map((model) => ({
          id: `${profile.id}/${model}`,
          label: model,
          provider: profile.name,
        })),
      );
  }

  async lease(
    modelId: string,
    signal: AbortSignal,
  ): Promise<PluginBackgroundModelLease> {
    signal.throwIfAborted();
    const choice = (await this.list()).find((item) => item.id === modelId);
    if (!choice) throw new Error("该模型不可用于后台任务，请重新选择模型");
    const profileId = modelId.slice(
      0,
      modelId.length - choice.label.length - 1,
    );
    const profile = await this.models.resolve(profileId);
    const token = randomBytes(32).toString("hex");
    const server = createServer((request, response) => {
      void this.forward(request, response, profile, choice.label, token, signal);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("模型连接未能启动，请重试");
    }
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", onAbort);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
    const onAbort = () => void release();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      await release();
      signal.throwIfAborted();
    }
    return {
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: token,
      model: choice.label,
      release,
    };
  }

  private async forward(
    request: IncomingMessage,
    response: ServerResponse,
    profile: Awaited<ReturnType<ModelProfileService["resolve"]>>,
    model: string,
    token: string,
    leaseSignal: AbortSignal,
  ): Promise<void> {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    if (
      request.method !== "POST" ||
      !["/v1/chat/completions", "/chat/completions"].includes(request.url ?? "")
    ) {
      response.writeHead(404).end();
      return;
    }
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    response.once("close", onClose);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_REQUEST_BYTES) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(bytes);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
        string,
        unknown
      >;
      body.model = model;
      const upstream = `${profile.baseUrl.replace(/\/+$/, "")}/chat/completions`;
      const headers = new Headers(
        resolveHeaderVariables(profile.headers ?? {}),
      );
      headers.set("content-type", "application/json");
      if (profile.apiKey)
        headers.set("authorization", `Bearer ${profile.apiKey}`);
      const result = await fetch(upstream, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.any([
          leaseSignal,
          disconnected.signal,
          AbortSignal.timeout(600_000),
        ]),
      });
      response.writeHead(result.status, {
        "content-type":
          result.headers.get("content-type") ?? "application/json",
      });
      if (result.body) {
        const reader = result.body.getReader();
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          response.write(next.value);
        }
      }
      response.end();
    } catch {
      if (response.destroyed) return;
      if (!response.headersSent)
        response.writeHead(502, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: { message: "模型请求未完成，请检查所选模型连接" },
        }),
      );
    } finally {
      response.off("close", onClose);
    }
  }
}
