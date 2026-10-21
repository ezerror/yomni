import { configureImageArtifacts } from "../apps/desktop/src/main/infrastructure/image-artifacts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
  mkdir,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { imagePath } from "../apps/desktop/src/main/infrastructure/image-artifacts";
import {
  generateImage as pluginGenerateImage,
  validateImageRequest,
} from "../../../../plugins/pal-imagegen/src/image-generation";
import {
  imageReferencePath,
  imageType,
  saveImageArtifact,
  prepareImageOutput,
} from "../apps/desktop/src/main/infrastructure/image-artifacts";
import { open } from "@modera/plugin-sdk/workspace-fs";
async function generateImage(
  input: Parameters<typeof pluginGenerateImage>[0],
  context: ToolContext,
  key: string,
  fetcher: typeof fetch,
  decode?: (bytes: Buffer) => Promise<boolean>,
  attachment?: (id: string, context: ToolContext) => Promise<Buffer>,
) {
  return pluginGenerateImage(input, context, key, fetcher, {
    prepare: async (bound) => {
      await prepareImageOutput(bound.workspacePath!, bound.sessionId);
    },
    async read(path, bound) {
      let bytes: Buffer;
      if (path.startsWith("attachment:")) {
        if (!attachment) throw new Error("IMAGE_ATTACHMENT_UNAVAILABLE");
        bytes = await attachment(path.slice(11), bound);
      } else {
        const handle = await open(
          await imageReferencePath(bound.workspacePath!, path),
          "r",
        );
        try {
          bytes = await handle.readFile();
        } finally {
          await handle.close();
        }
      }
      const mimeType = imageType(bytes);
      if (decode && !(await decode(bytes)))
        throw new Error("IMAGE_REFERENCE_INVALID");
      return { mimeType, data: bytes.toString("base64") };
    },
    async save(data, metadata, bound) {
      const bytes = Buffer.from(data, "base64");
      if (decode && !(await decode(bytes)))
        throw new Error("IMAGE_RESPONSE_INVALID");
      return saveImageArtifact(
        bytes,
        bound.workspacePath!,
        metadata,
        bound.signal,
        bound.sessionId,
      );
    },
  });
}
import type { ToolContext } from "@modera/contracts";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZkAAAAASUVORK5CYII=",
  "base64",
);
let workspace: string;
let profile: string;
let context: ToolContext;
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "modera-image-profile-"));
  configureImageArtifacts(profile);
  workspace = await mkdtemp(join(tmpdir(), "modera-images-"));
  context = {
    workspacePath: workspace,
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
  };
});
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
});
const request = { prompt: "A red kite", model: "gpt-image-1.5" };
const provider = () =>
  vi.fn(
    async () =>
      new Response(
        JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }),
      ),
  ) as unknown as typeof fetch;
describe("OpenAI image generation (mock provider, no paid requests)", () => {
  it("sends generation parameters and saves unique image and safe metadata", async () => {
    const fetcher = provider();
    const first = await generateImage(request, context, "test-secret", fetcher);
    const second = await generateImage(
      request,
      context,
      "test-secret",
      fetcher,
    );
    expect(first.path).not.toBe(second.path);
    expect(first.path.startsWith(profile)).toBe(true);
    expect(await readdir(workspace)).toEqual([]);
    expect(await readFile(first.path)).toEqual(png);
    const metadata = await readFile(
      first.path.replace("image.png", "metadata.json"),
      "utf8",
    );
    expect(metadata).not.toContain("test-secret");
    expect(JSON.parse(metadata).model).toBe(request.model);
    expect(vi.mocked(fetcher).mock.calls[0]![0]).toBe(
      "https://api.openai.com/v1/images/generations",
    );
    expect(
      JSON.parse(vi.mocked(fetcher).mock.calls[0]![1]!.body as string),
    ).toMatchObject({ n: 1, output_format: "png" });
  });
  it("uses multipart edits for project and host-authorized attachment references", async () => {
    await writeFile(join(workspace, "ref.png"), png);
    const fetcher = provider();
    const attachment = vi.fn(async () => png);
    await generateImage(
      {
        ...request,
        references: [
          "ref.png",
          "attachment:00000000-0000-0000-0000-000000000000",
        ],
      },
      context,
      "test-secret",
      fetcher,
      undefined,
      attachment,
    );
    expect(attachment).toHaveBeenCalledOnce();
    const [url, options] = vi.mocked(fetcher).mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    expect((options!.body as FormData).getAll("image[]")).toHaveLength(2);
    expect(options!.signal).toBeInstanceOf(AbortSignal);
  });
  it.each([
    "../ref.png",
    "C:\\ref.png",
    "ref.png:stream",
    ".git/config",
    "dir/../ref.png",
  ])("rejects unsafe reference %s before a paid call", async (path) => {
    const fetcher = provider();
    await expect(
      generateImage(
        { ...request, references: [path] },
        context,
        "secret",
        fetcher,
      ),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects unsupported models, sizes, and excessive references", () => {
    expect(() =>
      validateImageRequest({ ...request, model: "dall-e-3" }),
    ).toThrow("UNSUPPORTED");
    expect(() => validateImageRequest({ ...request, size: "256x256" })).toThrow(
      "UNSUPPORTED",
    );
    expect(() =>
      validateImageRequest({
        ...request,
        references: Array(9).fill("ref.png"),
      }),
    ).toThrow("LIMIT");
  });
  it("rejects malformed responses and failed image decoding", async () => {
    await expect(
      generateImage(
        request,
        context,
        "secret",
        vi.fn(
          async () => new Response('{"data":[{"b64_json":"ZmFrZQ=="}]}'),
        ) as typeof fetch,
      ),
    ).rejects.toThrow("IMAGE_RESPONSE_INVALID");
    await expect(
      generateImage(request, context, "secret", provider(), async () => false),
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
      generateImage(request, context, "secret", fetcher),
    ).rejects.toThrow(String(code));
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("does not start cancelled requests or overwrite a conflicting output directory", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = provider();
    await expect(
      generateImage(
        request,
        { ...context, signal: controller.signal },
        "secret",
        fetcher,
      ),
    ).rejects.toThrow();
    await writeFile(join(profile, "image-outputs"), "keep");
    await expect(
      generateImage(request, context, "secret", fetcher),
    ).rejects.toThrow("UNSAFE");
    expect(fetcher).not.toHaveBeenCalled();
    expect(await readFile(join(profile, "image-outputs"), "utf8")).toBe("keep");
  });
  it("rejects nonregular input paths", async () => {
    await mkdir(join(workspace, "folder"));
    await expect(imagePath(workspace, "folder")).rejects.toThrow("UNSAFE");
  });
  it("rejects linked artifact directories before contacting OpenAI", async () => {
    await mkdir(join(workspace, "real"));
    await symlink(
      join(workspace, "real"),
      join(profile, "image-outputs"),
      "junction",
    );
    const fetcher = provider();
    await expect(
      generateImage(request, context, "secret", fetcher),
    ).rejects.toThrow("UNSAFE");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects unauthorized attachments before contacting OpenAI", async () => {
    const fetcher = provider();
    const attachment = async () => {
      throw new Error("IMAGE_ATTACHMENT_OUTSIDE_CONVERSATION");
    };
    await expect(
      generateImage(
        {
          ...request,
          references: ["attachment:00000000-0000-0000-0000-000000000000"],
        },
        context,
        "secret",
        fetcher,
        undefined,
        attachment,
      ),
    ).rejects.toThrow("OUTSIDE_CONVERSATION");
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
      ),
    ).rejects.toThrow("IMAGE_CANCELLED");
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

it("reuses managed output references without accepting unrelated absolute files", async () => {
  const first = await generateImage(request, context, "secret", provider());
  const fetcher = provider();
  await generateImage(
    { ...request, references: [first.path] },
    context,
    "secret",
    fetcher,
  );
  expect(
    (vi.mocked(fetcher).mock.calls[0]![1]!.body as FormData).getAll("image[]"),
  ).toHaveLength(1);
  const outside = join(workspace, "outside.png");
  await writeFile(outside, png);
  const blocked = provider();
  await expect(
    generateImage(
      { ...request, references: [outside] },
      context,
      "secret",
      blocked,
    ),
  ).rejects.toThrow("IMAGE_PATH_INVALID");
  expect(blocked).not.toHaveBeenCalled();
});
