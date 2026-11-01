import { PNG } from "pngjs";
import { Buffer } from "node:buffer";
import type { ToolContext } from "@anypal/plugin-sdk/agent";
export function imageMimeType(
  bytes: Buffer,
): "image/png" | "image/jpeg" | "image/webp" {
  if (bytes.length < 12 || bytes.length > 25 * 1024 * 1024)
    throw new Error("IMAGE_BYTES_INVALID");
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  throw new Error("IMAGE_BYTES_INVALID");
}
export interface ImagePorts {
  prepare(context: ToolContext): Promise<void>;
  read(
    path: string,
    context: ToolContext,
  ): Promise<{ data: string; mimeType: string }>;
  save(
    data: string,
    metadata: Record<string, unknown>,
    context: ToolContext,
  ): Promise<{
    path: string;
    kind: string;
    images: { mimeType: string; data: string }[];
  }>;
}
const MAX_BYTES = 25 * 1024 * 1024;
export interface ImageRequest {
  provider?: string;
  connectionId?: string;
  cliModel?: string;
  prompt: string;
  model: string;
  size?: string;
  quality?: string;
  references?: readonly string[];
}

/** Deliberately narrow first-version model/parameter contract. */
export function validateImageRequest(input: ImageRequest) {
  if (
    !input ||
    typeof input.prompt !== "string" ||
    !input.prompt.trim() ||
    input.prompt.length > 32000
  )
    throw new Error("IMAGE_PROMPT_INVALID");
  if (
    ![
      "gpt-image-1",
      "gpt-image-1-mini",
      "gpt-image-1.5",
      "chatgpt-image-latest",
    ].includes(input.model)
  )
    throw new Error(
      "IMAGE_MODEL_UNSUPPORTED: choose a supported GPT Image model in settings",
    );
  if (
    input.size &&
    !["auto", "1024x1024", "1536x1024", "1024x1536"].includes(input.size)
  )
    throw new Error("IMAGE_SIZE_UNSUPPORTED");
  if (
    input.quality &&
    !["auto", "low", "medium", "high"].includes(input.quality)
  )
    throw new Error("IMAGE_QUALITY_UNSUPPORTED");
  if (
    input.references &&
    (!Array.isArray(input.references) || input.references.length > 8)
  )
    throw new Error("IMAGE_REFERENCE_LIMIT: at most 8 project images");
}

async function boundedResponse(response: Response) {
  if (!response.body) throw new Error("IMAGE_RESPONSE_INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.length;
      if (total > MAX_BYTES * 1.4) throw new Error("IMAGE_RESPONSE_TOO_LARGE");
      chunks.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("IMAGE_RESPONSE_INVALID");
    return parsed as {
      data?: { b64_json?: string }[];
    };
  } catch {
    throw new Error("IMAGE_RESPONSE_INVALID");
  }
}

export async function generateImage(
  input: ImageRequest,
  context: ToolContext,
  key: string,
  fetcher: typeof fetch = fetch,
  ports: ImagePorts,
) {
  validateImageRequest(input);
  if (!context.workspacePath) throw new Error("IMAGE_PROJECT_REQUIRED");
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(180000)]);
  signal.throwIfAborted();
  await ports.prepare({ ...context, signal });
  const references = [];
  for (const path of input.references ?? []) {
    signal.throwIfAborted();
    const resource = await ports.read(path, { ...context, signal });
    references.push({
      bytes: Buffer.from(resource.data, "base64"),
      type: resource.mimeType,
    });
  }
  const parameters = {
    model: input.model,
    prompt: input.prompt,
    n: 1,
    size: input.size ?? "auto",
    quality: input.quality ?? "auto",
    output_format: "png",
  };
  let body: BodyInit;
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (references.length) {
    const form = new FormData();
    for (const [name, value] of Object.entries(parameters))
      form.set(name, String(value));
    for (const ref of references)
      form.append(
        "image[]",
        new Blob([new Uint8Array(ref.bytes)], { type: ref.type }),
        `reference.${ref.type.split("/")[1]}`,
      );
    body = form;
  } else {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(parameters);
  }
  let response: Response;
  try {
    response = await fetcher(
      `https://api.openai.com/v1/images/${references.length ? "edits" : "generations"}`,
      { method: "POST", headers, body, signal, redirect: "error" },
    );
  } catch {
    if (signal.aborted)
      throw new Error(
        context.signal.aborted
          ? "IMAGE_CANCELLED"
          : "IMAGE_TIMEOUT: request may have been billed; do not automatically retry",
      );
    throw new Error(
      "IMAGE_NETWORK_FAILED: check proxy and connection; do not automatically retry",
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 401 || response.status === 403
        ? "IMAGE_AUTH_FAILED: update OpenAI credentials in Image generation settings"
        : response.status === 429
          ? "IMAGE_QUOTA_OR_RATE_LIMIT: check OpenAI quota"
          : response.status === 404
            ? "IMAGE_MODEL_UNAVAILABLE"
            : `IMAGE_API_FAILED: HTTP ${response.status}`,
    );
  }
  const result = await boundedResponse(response);
  const base64 =
    result.data?.length === 1 ? result.data[0]?.b64_json : undefined;
  if (
    typeof base64 !== "string" ||
    !base64.length ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  )
    throw new Error("IMAGE_RESPONSE_INVALID");
  const bytes = Buffer.from(base64, "base64");
  if (
    bytes.length > MAX_BYTES ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    throw new Error("IMAGE_RESPONSE_INVALID");
  // Format decoding belongs to the producer, not the generic resource store.
  try {
    if (bytes.length < 33 || bytes.toString("ascii", 12, 16) !== "IHDR")
      throw new Error();
    const width = bytes.readUInt32BE(16),
      height = bytes.readUInt32BE(20);
    if (!width || !height || width > 4096 || height > 4096) throw new Error();
    PNG.sync.read(bytes, { checkCRC: true });
  } catch {
    throw new Error("IMAGE_RESPONSE_INVALID");
  }
  return {
    ...(await ports.save(
      bytes.toString("base64"),
      { provider: "openai", ...parameters, references: input.references ?? [] },
      { ...context, signal },
    )),
    model: input.model,
  };
}
