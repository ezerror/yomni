import type { DiscoverModelsInput, ModelProtocol } from "@modera/contracts";
import {
  completionEndpoint,
  mergeChatModels,
  modelsEndpoint,
  validateModelHeaders,
} from "@modera/model-catalog";

export interface ModelEndpoint {
  readonly protocol: ModelProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly headers?: Readonly<Record<string, string>>;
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
    const body = (await response.json()) as { data?: { id?: unknown }[] };
    if (!Array.isArray(body.data))
      throw new Error("Invalid model list response");
    return mergeChatModels(
      seeds,
      body.data
        .map((item) => item?.id)
        .filter((id): id is string => typeof id === "string"),
    );
  }

  async test(endpoint: ModelEndpoint, model: string): Promise<void> {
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
