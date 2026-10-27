import { beforeEach, expect, it, vi } from "vitest";
import type { ToolContext } from "@anypal/contracts";
import {
  generateImage,
  validateImageRequest,
  type ImagePorts,
} from "../src/image-generation";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=",
  "base64",
);
const request = { prompt: "A red kite", model: "gpt-image-1.5" };
let context: ToolContext;
let ports: ImagePorts;
beforeEach(() => {
  context = {
    workspacePath: "project",
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
  ports = {
    prepare: vi.fn(async () => {}),
    read: vi.fn(async () => ({
      mimeType: "image/png",
      data: png.toString("base64"),
    })),
    save: vi.fn(async (data) => ({
      path: "managed-output/image.png",
      kind: "generated-image",
      images: [{ mimeType: "image/png", data }],
    })),
  };
});
const provider = () =>
  vi.fn(
    async () =>
      new Response(
        JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
      ),
  ) as unknown as typeof fetch;

it("sends generation parameters and delegates artifact saving without including credentials", async () => {
  const fetcher = provider();
  const result = await generateImage(
    request,
    context,
    "test-secret",
    fetcher,
    ports,
  );
  expect(result).toMatchObject({
    path: "managed-output/image.png",
    model: request.model,
  });
  expect(vi.mocked(fetcher).mock.calls[0]![0]).toBe(
    "https://api.openai.com/v1/images/generations",
  );
  expect(
    JSON.parse(vi.mocked(fetcher).mock.calls[0]![1]!.body as string),
  ).toMatchObject({
    n: 1,
    output_format: "png",
  });
  expect(ports.save).toHaveBeenCalledWith(
    png.toString("base64"),
    expect.objectContaining({ model: request.model, provider: "openai" }),
    expect.objectContaining({ sessionId: "session" }),
  );
  expect(JSON.stringify(vi.mocked(ports.save).mock.calls)).not.toContain(
    "test-secret",
  );
});

it("uses multipart edits and delegates project and attachment reference authorization", async () => {
  const fetcher = provider();
  const references = [
    "ref.png",
    "attachment:00000000-0000-0000-0000-000000000000",
  ];
  await generateImage(
    { ...request, references },
    context,
    "secret",
    fetcher,
    ports,
  );
  expect(ports.read).toHaveBeenCalledTimes(2);
  expect(vi.mocked(ports.read).mock.calls.map(([path]) => path)).toEqual(
    references,
  );
  const [url, options] = vi.mocked(fetcher).mock.calls[0]!;
  expect(url).toBe("https://api.openai.com/v1/images/edits");
  expect((options!.body as FormData).getAll("image[]")).toHaveLength(2);
  expect(options!.signal).toBeInstanceOf(AbortSignal);
});

it("never contacts the provider when the artifact or reference provider denies access", async () => {
  const fetcher = provider();
  vi.mocked(ports.prepare).mockRejectedValueOnce(
    new Error("IMAGE_PATH_UNSAFE"),
  );
  await expect(
    generateImage(request, context, "secret", fetcher, ports),
  ).rejects.toThrow("UNSAFE");
  vi.mocked(ports.read).mockRejectedValueOnce(
    new Error("IMAGE_ATTACHMENT_OUTSIDE_CONVERSATION"),
  );
  await expect(
    generateImage(
      { ...request, references: ["attachment:denied"] },
      context,
      "secret",
      fetcher,
      ports,
    ),
  ).rejects.toThrow("OUTSIDE_CONVERSATION");
  expect(fetcher).not.toHaveBeenCalled();
});

it("rejects unsupported models, sizes and excessive references", () => {
  expect(() => validateImageRequest({ ...request, model: "dall-e-3" })).toThrow(
    "UNSUPPORTED",
  );
  expect(() => validateImageRequest({ ...request, size: "256x256" })).toThrow(
    "UNSUPPORTED",
  );
  expect(() =>
    validateImageRequest({ ...request, references: Array(9).fill("ref.png") }),
  ).toThrow("LIMIT");
});

it("rejects malformed responses and propagates artifact decoding failures", async () => {
  await expect(
    generateImage(
      request,
      context,
      "secret",
      vi.fn(
        async () => new Response('{"data":[{"b64_json":"ZmFrZQ=="}]}'),
      ) as typeof fetch,
      ports,
    ),
  ).rejects.toThrow("IMAGE_RESPONSE_INVALID");
  expect(ports.save).not.toHaveBeenCalled();
  vi.mocked(ports.save).mockRejectedValueOnce(
    new Error("IMAGE_RESPONSE_INVALID"),
  );
  await expect(
    generateImage(request, context, "secret", provider(), ports),
  ).rejects.toThrow("IMAGE_RESPONSE_INVALID");
});

it.each([
  [401, "AUTH"],
  [429, "QUOTA"],
  [404, "MODEL"],
  [500, "API"],
])("sanitizes HTTP %s and never retries", async (status, code) => {
  const fetcher = vi.fn(
    async () => new Response("secret echoed", { status: Number(status) }),
  ) as typeof fetch;
  await expect(
    generateImage(request, context, "secret", fetcher, ports),
  ).rejects.toThrow(String(code));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(ports.save).not.toHaveBeenCalled();
});

it("does not prepare artifacts or contact the provider for an already cancelled request", async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = provider();
  await expect(
    generateImage(
      request,
      { ...context, signal: controller.signal },
      "secret",
      fetcher,
      ports,
    ),
  ).rejects.toThrow();
  expect(ports.prepare).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it("cancels an in-flight paid request without retrying or leaking network errors", async () => {
  const controller = new AbortController();
  const fetcher = vi.fn(async (_url, options) => {
    controller.abort();
    options?.signal?.throwIfAborted();
    throw new Error("secret network failure");
  }) as typeof fetch;
  await expect(
    generateImage(
      request,
      { ...context, signal: controller.signal },
      "secret",
      fetcher,
      ports,
    ),
  ).rejects.toThrow("IMAGE_CANCELLED");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("rejects PNG files with valid signatures but broken image streams before persistence", async () => {
  const broken = Buffer.from(png);
  broken[40] ^= 0xff;
  const fetcher = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ data: [{ b64_json: broken.toString("base64") }] }),
      ),
  ) as typeof fetch;
  await expect(
    generateImage(request, context, "secret", fetcher, ports),
  ).rejects.toThrow("IMAGE_RESPONSE_INVALID");
  expect(ports.save).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledOnce();
});
