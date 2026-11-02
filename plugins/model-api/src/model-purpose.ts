import type { CatalogModel } from "@anypal/contracts/model-profiles";

export type ModelPurpose = "chat" | "embedding";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
const supported = (value: unknown): boolean | undefined =>
  typeof value === "boolean"
    ? value
    : typeof record(value).supported === "boolean"
      ? (record(value).supported as boolean)
      : undefined;

function outputPurpose(value: unknown, purpose: ModelPurpose) {
  const output = strings(value).map((item) => item.toLowerCase());
  if (!output.length) return undefined;
  const embedding = output.some((item) => /^embeddings?$/.test(item));
  if (purpose === "embedding") return embedding;
  return (
    output.includes("text") &&
    !embedding &&
    !output.some((item) => /^(image|audio|video)(\/|$)/.test(item))
  );
}

function metadataSupport(metadata: unknown, purpose: ModelPurpose) {
  const model = record(metadata);
  const endpoints = strings(model.supported_endpoints);
  if (endpoints.length) {
    return endpoints.some((value) =>
      purpose === "embedding"
        ? /(^|\/)embeddings\/?$/.test(value)
        : /(^|\/)(chat\/completions|messages)\/?$/.test(value),
    );
  }

  const capabilities = record(model.capabilities);
  const chat = supported(capabilities.chat_completion ?? capabilities.chat);
  const embedding = supported(
    capabilities.embedding ?? capabilities.embeddings,
  );
  if (purpose === "chat" && chat !== undefined) return chat;
  if (purpose === "embedding" && embedding !== undefined) return embedding;
  if (purpose === "chat" && embedding === true) return false;
  if (purpose === "embedding" && chat === true) return false;

  for (const type of [model.type, model.task, model.pipeline_tag]) {
    if (typeof type !== "string") continue;
    if (/^(embedding|embeddings|feature-extraction)$/i.test(type))
      return purpose === "embedding";
    if (/^(chat|chat-completions|chat_completion|conversational)$/i.test(type))
      return purpose === "chat";
    if (
      /^(image|audio|video|realtime|rerank|reranking|moderation|ocr|completion|text-to-image|text-to-speech|automatic-speech-recognition|text-classification)$/i.test(
        type,
      )
    )
      return false;
  }

  const output = outputPurpose(
    record(model.architecture).output_modalities ??
      record(model.modalities).output ??
      model.output_modalities,
    purpose,
  );
  // Text output alone does not establish chat support (ASR and OCR also return
  // text). Keep ID-only exclusions unless chat support is explicitly declared.
  return purpose === "chat" && output === true ? undefined : output;
}

// A fallback for /models responses containing IDs only, not a capability claim.
const OTHER_MODEL =
  /(^|[\/_.:-])(rerank\w*|realtime|audio|tts|whisper|transcri(?:be|ption)\w*|speech|dall-?e|image(?:gen|edit)?|imagen\d*|flux\w*|stable-diffusion|sora\d*|video|ocr|moderation)(?=$|[\/_.:-])/i;
const EMBEDDING_MODEL =
  /(^|[\/_.:-])(embed(?:ding)?s?|embeddinggemma|text2vec|bge|e5|gte|all-minilm|multilingual-e5)(?=$|[\/_.:-])/i;

/** Discovery only: callers must not use this to delete saved/manual choices. */
export function modelSupportsPurpose(
  id: string,
  purpose: ModelPurpose,
  metadata?: unknown,
  catalogModel?: Pick<CatalogModel, "output">,
): boolean {
  const declared = metadataSupport(metadata, purpose);
  if (declared !== undefined) return declared;
  if (OTHER_MODEL.test(id)) return false;
  if (EMBEDDING_MODEL.test(id)) return purpose === "embedding";
  const catalog = outputPurpose(catalogModel?.output, purpose);
  if (catalog !== undefined) return catalog;
  // Unknown chat IDs remain discoverable. Unknown embedding IDs can be entered
  // manually, but must not turn an untyped /models response into a vector list.
  return purpose === "chat";
}

export function mergeChatModels(
  ...lists: readonly (readonly string[])[]
): readonly string[] {
  return [
    ...new Set(lists.flatMap((list) => list).map((id) => id.trim())),
  ].filter((id) => id && modelSupportsPurpose(id, "chat"));
}
