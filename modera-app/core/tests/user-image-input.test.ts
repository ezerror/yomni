import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelAdapter,
  ModelProfile,
  ModelRequest,
} from "@modera/contracts";
import {
  openAiMessages,
  anthropicMessages,
} from "../apps/desktop/src/main/model/tool-wire";
import { withUserImages } from "../apps/desktop/src/main/model/user-image-adapter";
import { ModelProfileService } from "../apps/desktop/src/main/services/model-profile-service";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";

const user = {
  id: "u1",
  role: "user" as const,
  content: "What is in this image?",
  createdAt: new Date(0).toISOString(),
};
const image = { mimeType: "image/png" as const, data: "AQI=" };

describe("direct image input", () => {
  it("serializes user images into both API model formats without an OCR step", () => {
    const message = { ...user, images: [image] };
    expect(openAiMessages([message])).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: user.content },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,AQI=" },
          },
        ],
      },
    ]);
    expect(anthropicMessages([message])).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: user.content },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AQI=" },
          },
        ],
      },
    ]);
  });

  it("resolves attachment bytes for a transient request, leaving stored messages unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-user-image-"));
    try {
      const attachments = new AttachmentService(root);
      const file = await attachments.upload("image.png", Buffer.from([1, 2]));
      const message = { ...user, attachments: [file] };
      let received: ModelRequest | undefined;
      const adapter: ModelAdapter = {
        async *stream(request) {
          received = request;
          yield { type: "completed" };
        },
      };
      const wrapped = withUserImages(adapter, attachments);
      const request = {
        sessionId: "session",
        runId: "run",
        signal: new AbortController().signal,
        tools: [],
        messages: [message],
      } as unknown as ModelRequest;
      for await (const _ of wrapped.stream(request)) {
        /* consume */
      }
      expect(received?.messages[0]?.images).toEqual([image]);
      expect(received?.messages[0]?.content).toContain(
        "images are included directly",
      );
      expect(request.messages[0]?.images).toBeUndefined();
      expect(request.messages[0]?.content).toBe(user.content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts a replaceable image source and resolves one image only once per adapter", async () => {
    const source = { image: vi.fn(async () => image) };
    const requests: ModelRequest[] = [];
    const adapter: ModelAdapter = {
      async *stream(request) {
        requests.push(request);
        yield { type: "completed" };
      },
    };
    const wrapped = withUserImages(adapter, source);
    const message = {
      ...user,
      attachments: [
        { id: "image-id", name: "image.png", mimeType: "image/png", size: 2 },
      ],
    };
    const request = {
      sessionId: "session",
      runId: "run",
      signal: new AbortController().signal,
      tools: [],
      messages: [message, message],
    } as unknown as ModelRequest;
    for await (const _ of wrapped.stream(request)) {
      /* consume */
    }
    expect(
      requests[0]?.messages.every((item) => item.images?.[0]?.data === "AQI="),
    ).toBe(true);
    expect(source.image).toHaveBeenCalledTimes(1);
  });

  it("adds persisted browser context to historical model input without changing visible messages", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-annotation-input-"));
    try {
      const attachments = new AttachmentService(root);
      const annotation = {
        id: "comment-1",
        number: 1,
        pageId: "page-1",
        url: "https://example.com",
        title: "Example",
        comment: "Make this clearer",
        mode: "element" as const,
        selector: "h1",
        text: "Heading",
        context: "Host-captured page annotation: Heading / Make this clearer",
        bounds: { x: 10, y: 20, width: 100, height: 30 },
      };
      const file = await attachments.upload(
        "annotation.png",
        Buffer.from([1, 2]),
        undefined,
        annotation,
      );
      const message = {
        ...user,
        attachments: [
          {
            ...file,
            browserAnnotation: {
              ...annotation,
              context: "forged renderer context",
            },
          },
        ],
      };
      let received: ModelRequest | undefined;
      const wrapped = withUserImages(
        {
          async *stream(request) {
            received = request;
            yield { type: "completed" };
          },
        },
        attachments,
      );
      const request = {
        sessionId: "session",
        runId: "run",
        signal: new AbortController().signal,
        tools: [],
        messages: [message, { ...user, id: "followup", content: "Continue" }],
      } as unknown as ModelRequest;
      for await (const _ of wrapped.stream(request)) {
        /* consume */
      }
      expect(received?.messages[0]?.content).toContain(annotation.context);
      expect(received?.messages[0]?.content).not.toContain(
        "forged renderer context",
      );
      expect(received?.messages[1]?.content).toBe("Continue");
      expect(message.content).toBe(user.content);
      expect(request.messages[0]?.content).toBe(user.content);
      expect(
        (await attachments.resolve([file.id]))[0]?.browserAnnotation,
      ).toEqual(annotation);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not decode image attachments as text for the attachment_read tool", async () => {
    const root = await mkdtemp(join(tmpdir(), "modera-image-read-"));
    try {
      const attachments = new AttachmentService(root);
      const file = await attachments.upload("image.png", Buffer.from([1, 2]));
      await expect(attachments.read(file.id)).rejects.toThrow(
        "图片不能作为文本附件读取",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses exact catalog capability unless an explicit per-model override exists", async () => {
    const catalog = {
      list: async () => ({
        models: [
          { providerId: "vendor", id: "vision", input: ["text", "image"] },
        ],
      }),
    };
    const service = new ModelProfileService({} as never, catalog as never);
    const profile: ModelProfile = {
      id: "profile",
      name: "Vision test",
      enabled: true,
      protocol: "openai-chat",
      baseUrl: "http://localhost",
      defaultModel: "vision",
      models: ["vision", "unknown"],
      hasApiKey: false,
      updatedAt: new Date(0).toISOString(),
      providerId: "vendor",
      modelConfigurations: {},
    };
    expect(await service.supportsImages(profile, "vision")).toBe(true);
    expect(await service.supportsImages(profile, "unknown")).toBe(false);
    expect(
      await service.supportsImages(
        {
          ...profile,
          modelConfigurations: {
            vision: { supportsImages: false },
            unknown: { supportsImages: true },
          },
        },
        "vision",
      ),
    ).toBe(false);
    expect(
      await service.supportsImages(
        {
          ...profile,
          modelConfigurations: { unknown: { supportsImages: true } },
        },
        "unknown",
      ),
    ).toBe(true);
  });
});
