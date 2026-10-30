import type {
  CatalogModel,
  DiscoverModelsInput,
  ModelProtocol,
} from "@anypal/contracts";
import {
  completionEndpoint,
  modelSupportsPurpose,
  modelsEndpoint,
  validateModelHeaders,
} from "@anypal/model-catalog";

export interface ModelEndpoint {
  readonly purpose?: "chat" | "embedding";
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly catalogModels?: readonly CatalogModel[];
}

export interface ModelEndpointAdapter {
  discover(
    endpoint: ModelEndpoint,
    seeds: readonly string[],
  ): Promise<readonly string[]>;
  test(endpoint: ModelEndpoint, model: string): Promise<void>;
}

export function endpointHeaders(
  endpoint: ModelEndpoint,
): Record<string, string> {
  validateModelHeaders(endpoint.headers);
  return {
    ...endpoint.headers,
    ...(endpoint.protocol === "anthropic-messages"
      ? { "x-api-key": endpoint.apiKey, "anthropic-version": "2023-06-01" }
      : endpoint.apiKey
        ? { Authorization: `Bearer ${endpoint.apiKey}` }
        : {}),
  };
}

/** Separate discovery and inference: /models is not a health check. */
export class HttpModelEndpoint implements ModelEndpointAdapter {
  async discover(
    endpoint: ModelEndpoint,
    seeds: DiscoverModelsInput["seedModels"],
  ) {
    const response = await fetch(
      modelsEndpoint(endpoint.baseUrl, endpoint.protocol),
      {
        signal: AbortSignal.timeout(20_000),
        redirect: "error",
        headers: endpointHeaders(endpoint),
      },
    );
    if (!response.ok)
      throw new Error(
        `读取模型列表失败 / Model discovery failed (HTTP ${response.status})`,
      );
    const body = (await response.json()) as { data?: unknown[] };
    if (!Array.isArray(body.data))
      throw new Error("Invalid model list response");
    const ids = body.data.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const rawId = (item as { id?: unknown }).id;
      if (typeof rawId !== "string" || !rawId.trim()) return [];
      const id = rawId.trim();
      return modelSupportsPurpose(
        id,
        endpoint.purpose ?? "chat",
        item,
        endpoint.catalogModels?.find((model) => model.id === id),
      )
        ? [id]
        : [];
    });
    // Seeds are explicit caller choices; discovery never removes configured IDs.
    return [
      ...new Set([...seeds, ...ids].map((id) => id.trim()).filter(Boolean)),
    ];
  }

  async test(endpoint: ModelEndpoint, model: string): Promise<void> {
    if (endpoint.purpose === "embedding") {
      const response = await fetch(
        `${endpoint.baseUrl.replace(/\/+$/, "")}/embeddings`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
          headers: {
            ...endpointHeaders(endpoint),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model, input: ["PAL model test"] }),
        },
      );
      if (!response.ok)
        throw new Error(`向量模型调用失败 (HTTP ${response.status})`);
      const body = (await response.json()) as {
        data?: { embedding?: unknown }[];
      };
      const vector = body.data?.[0]?.embedding;
      if (
        !Array.isArray(vector) ||
        !vector.length ||
        vector.some(
          (value) => typeof value !== "number" || !Number.isFinite(value),
        )
      )
        throw new Error("向量模型返回结果无效");
      return;
    }
    const response = await fetch(
      completionEndpoint(endpoint.baseUrl, endpoint.protocol),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: {
          ...endpointHeaders(endpoint),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Reply OK." }],
          max_tokens: 32,
          stream: false,
        }),
      },
    );
    if (!response.ok)
      throw new Error(
        `模型调用失败 / Model request failed (HTTP ${response.status})`,
      );
    const body = (await response.json()) as {
      choices?: unknown[];
      content?: unknown[];
      error?: unknown;
    };
    if (
      body.error ||
      !(endpoint.protocol === "anthropic-messages"
        ? body.content?.length
        : body.choices?.length)
    )
      throw new Error("Invalid model inference response");
  }
}
