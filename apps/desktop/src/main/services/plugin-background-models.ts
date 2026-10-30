import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  modelDefaultEffort,
  modelEfforts,
  resolveHeaderVariables,
  resolveModelBudget,
} from "@anypal/model-catalog";
import type {
  ChatMessage,
  ModelProfile,
  PluginBackgroundModel,
  PluginBackgroundModelLease,
  PluginTextCompletionRequest,
  PluginTextCompletionResult,
  PluginTextModel,
  RunId,
  SessionId,
  TokenUsage,
} from "@anypal/contracts";
import type { ModelProfileService } from "./model-profile-service";
import { createModelAdapter } from "../model/create-model-adapter";

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const completionRequest = z
  .object({
    modelId: z.string().min(1),
    prompt: z.string().trim().min(1),
    system: z.string().optional(),
    maxOutputTokens: z.number().int().positive().safe().optional(),
    reasoningEffort: z
      .enum([
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "default",
      ])
      .optional(),
    responseFormat: z.enum(["text", "json"]).optional(),
    extraBody: z.record(z.unknown()).optional(),
    timeoutMs: z.number().int().positive().max(2_147_483_647).optional(),
  })
  .strict();
const reservedParameters = new Set([
  "model",
  "messages",
  "tools",
  "functions",
  "tool_choice",
  "function_call",
  "parallel_tool_calls",
  "stream",
  "max_tokens",
  "max_completion_tokens",
  "reasoning_effort",
]);
const textModelAvailable = (profile: ModelProfile) =>
  profile.enabled &&
  profile.purpose !== "embedding" &&
  profile.connection?.kind !== "agent";
const supportsExtraBody = (profile: ModelProfile) =>
  profile.protocol === "openai-chat" &&
  (!profile.connection || profile.connection.kind === "api");

/** Keeps model credentials in the host while a plugin-owned worker uses an API endpoint. */
export class PluginBackgroundModels {
  constructor(private readonly models: ModelProfileService) {}

  async listTextModels(): Promise<readonly PluginTextModel[]> {
    return (await this.models.list())
      .filter(textModelAvailable)
      .flatMap((profile) =>
        profile.models
          .filter((model) => modelEfforts(profile, model).length > 0)
          .map((model) => ({
            id: `${profile.id}/${model}`,
            label:
              profile.modelConfigurations?.[model]?.alias ||
              profile.modelCatalog?.[model]?.name ||
              model,
            provider: profile.name,
            reasoningEfforts: [...modelEfforts(profile, model)],
            defaultReasoningEffort: modelDefaultEffort(profile, model),
            supportsExtraBody: supportsExtraBody(profile),
          })),
      );
  }

  async complete(
    input: PluginTextCompletionRequest,
    lifetime: AbortSignal,
  ): Promise<PluginTextCompletionResult> {
    lifetime.throwIfAborted();
    const parsed = completionRequest.safeParse(input);
    if (!parsed.success)
      throw new Error("Check the background text model request settings");
    const request = parsed.data;
    let bytes: number;
    try {
      bytes = Buffer.byteLength(JSON.stringify(request));
    } catch {
      throw new Error(
        "Background text model parameters must contain JSON data",
      );
    }
    if (bytes > MAX_REQUEST_BYTES)
      throw new Error("Background text model request exceeds its size limit");
    if (
      Object.keys(request.extraBody ?? {}).some((key) =>
        reservedParameters.has(key),
      )
    )
      throw new Error(
        "Use the background text request fields for model, messages, tools, output limits and reasoning",
      );
    const profiles = await this.models.list();
    const choice = profiles
      .filter(textModelAvailable)
      .flatMap((profile) =>
        profile.models.map((model) => ({
          profileId: profile.id,
          model,
          id: `${profile.id}/${model}`,
        })),
      )
      .find((item) => item.id === request.modelId);
    if (!choice) throw new Error("Choose an enabled background text model");
    const profile = await this.models.resolve(choice.profileId);
    lifetime.throwIfAborted();
    if (!textModelAvailable(profile) || !profile.models.includes(choice.model))
      throw new Error("The background text model is no longer available");
    const reasoningEffort =
      request.reasoningEffort ?? modelDefaultEffort(profile, choice.model);
    if (!modelEfforts(profile, choice.model).includes(reasoningEffort))
      throw new Error("Choose a reasoning level enabled for this model");
    const custom = Object.keys(request.extraBody ?? {}).length > 0;
    if (custom && !supportsExtraBody(profile))
      throw new Error(
        "Custom background parameters require an OpenAI-compatible API model",
      );
    const bounded =
      request.maxOutputTokens === undefined
        ? profile
        : {
            ...profile,
            modelBudgets: {
              ...profile.modelBudgets,
              [choice.model]: {
                ...profile.modelBudgets?.[choice.model],
                maxOutputTokens: request.maxOutputTokens,
              },
            },
          };
    const sessionId = `background-${randomUUID()}` as SessionId;
    const runId = randomUUID() as RunId;
    const selection = {
      profileId: choice.profileId,
      model: choice.model,
      reasoningEffort,
    };
    const runInput = {
      projectId: "independent",
      sessionId,
      selection,
      content: request.prompt,
    };
    const adapter = custom
      ? createModelAdapter(bounded, runInput, { extraBody: request.extraBody! })
      : this.models.createAdapter(bounded, runInput);
    const message = (
      role: ChatMessage["role"],
      content: string,
    ): ChatMessage => ({
      id: randomUUID(),
      role,
      content,
      createdAt: new Date().toISOString(),
    });
    const system = [
      request.system,
      request.responseFormat === "json"
        ? "Return only valid JSON matching the requested schema."
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    const signal = AbortSignal.any([
      lifetime,
      AbortSignal.timeout(request.timeoutMs ?? 600_000),
    ]);
    signal.throwIfAborted();
    let text = "";
    let usage: TokenUsage | undefined;
    const { maxOutputTokens } = resolveModelBudget(bounded, choice.model);
    for await (const event of adapter.stream({
      sessionId,
      runId,
      signal,
      tools: [],
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      messages: [
        ...(system ? [message("system", system)] : []),
        message("user", request.prompt),
      ],
    })) {
      signal.throwIfAborted();
      if (event.type === "text-delta") text += event.text;
      if (event.type === "completed" && event.usage) usage = { ...event.usage };
    }
    signal.throwIfAborted();
    if (!text.trim())
      throw new Error(
        "The background text model returned no text; choose another model and retry",
      );
    return { text, ...(usage ? { usage } : {}) };
  }

  async listEmbeddings(): Promise<readonly PluginBackgroundModel[]> {
    const profiles = await this.models.list();
    const local = ((await this.models.localEmbeddings?.list()) ?? [])
      .filter((model) => model.enabled)
      .map((model) => ({
        id: `onnx/${model.id}`,
        label: model.label,
        provider: "ONNX (Local)",
      }));
    return [
      ...local,
      ...profiles
        .filter(
          (profile) =>
            profile.enabled &&
            profile.purpose === "embedding" &&
            profile.protocol === "openai-chat" &&
            (!profile.connection || profile.connection.kind === "api"),
        )
        .flatMap((profile) =>
          profile.models.map((model) => ({
            id: `${profile.id}/${model}`,
            label: model,
            provider: profile.name,
          })),
        ),
    ];
  }

  async embed(
    modelId: string,
    texts: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly (readonly number[])[]> {
    signal.throwIfAborted();
    if (
      !Array.isArray(texts) ||
      !texts.length ||
      texts.length > 64 ||
      texts.some(
        (value) =>
          typeof value !== "string" || !value.trim() || value.length > 32000,
      ) ||
      texts.reduce((size, value) => size + value.length, 0) > 200000
    )
      throw new Error("向量化内容无效或过长");
    const choice = (await this.listEmbeddings()).find(
      (item) => item.id === modelId,
    );
    if (!choice) throw new Error("向量模型不可用，请在模型设置中启用");
    if (modelId.startsWith("onnx/")) {
      if (!this.models.localEmbeddings) throw new Error("本地向量服务不可用");
      return this.models.localEmbeddings.embed(
        modelId.slice(5),
        texts,
        AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      );
    }
    const profile = await this.models.resolve(
      modelId.slice(0, modelId.length - choice.label.length - 1),
    );
    const headers = new Headers(resolveHeaderVariables(profile.headers ?? {}));
    headers.set("content-type", "application/json");
    if (profile.apiKey)
      headers.set("authorization", `Bearer ${profile.apiKey}`);
    const response = await fetch(
      `${profile.baseUrl.replace(/\/+$/, "")}/embeddings`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ model: choice.label, input: texts }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      },
    );
    if (!response.ok) throw new Error("向量化请求失败，请检查模型连接");
    const result: unknown = await response.json();
    const data = (result as { data?: unknown })?.data;
    if (!Array.isArray(data) || data.length !== texts.length)
      throw new Error("向量模型返回结果无效");
    const vectors: number[][] = new Array(texts.length);
    for (const item of data) {
      const index = item?.index;
      const vector = item?.embedding;
      if (
        !Number.isSafeInteger(index) ||
        index < 0 ||
        index >= texts.length ||
        vectors[index] ||
        !Array.isArray(vector) ||
        !vector.length ||
        vector.length > 65536 ||
        vector.some(
          (value: unknown) =>
            typeof value !== "number" || !Number.isFinite(value),
        )
      )
        throw new Error("向量模型返回结果无效");
      vectors[index] = vector;
    }
    if (
      vectors.some((vector) => !vector || vector.length !== vectors[0]!.length)
    )
      throw new Error("向量模型返回维度不一致");
    return vectors;
  }

  async list(): Promise<readonly PluginBackgroundModel[]> {
    const profiles = await this.models.list();
    return profiles
      .filter(
        (profile) =>
          profile.enabled &&
          profile.purpose !== "embedding" &&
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
      void this.forward(
        request,
        response,
        profile,
        choice.label,
        token,
        signal,
      );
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
