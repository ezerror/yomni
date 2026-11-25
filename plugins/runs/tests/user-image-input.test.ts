import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ModelAdapter,
  ModelProfile,
  ModelRequest,
} from "@yomni/contracts";
import {
  openAiMessages,
  anthropicMessages,
} from "../../../tools/test-fixtures/model-wire";
import { withUserImages } from "../src/user-image-adapter";
import { modelOwnerFixture } from "../../../tools/test-fixtures/model-owner";
import type { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";

async function createAttachmentClient(root: string) {
  return (await conversationOwner({ root, content: true })).attachments;
}

const user = {
  id: "u1",
  role: "user" as const,
  content: "What is in this image?",
  createdAt: new Date(0).toISOString(),
};
const image = { mimeType: "image/png" as const, data: "AQI=" };

describe("direct image input", () => {
  it("serializes user images into both API model formats without an OCR step", async () => {
    const message = { ...user, images: [image] };
    expect(await openAiMessages([message])).toEqual([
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
    expect(await anthropicMessages([message])).toEqual([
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
    const root = await mkdtemp(join(tmpdir(), "yomni-user-image-"));
    try {
      const attachments = await createAttachmentClient(root);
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
    const root = await mkdtemp(join(tmpdir(), "yomni-annotation-input-"));
    try {
      const attachments = await createAttachmentClient(root);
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
    const root = await mkdtemp(join(tmpdir(), "yomni-image-read-"));
    try {
      const attachments = await createAttachmentClient(root);
      const file = await attachments.upload("image.png", Buffer.from([1, 2]));
      await expect(attachments.read(file.id)).rejects.toThrow(
        "图片不能作为文本附件读取",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("sends the persisted old-side code review annotation with the visible user instruction", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-code-review-input-"));
    try {
      const attachments = await createAttachmentClient(root);
      const annotation = {
        id: randomUUID(),
        panelId: "yomni.git.panel",
        runId: "reviewed-turn",
        path: "src/validate.ts",
        side: "before" as const,
        startLine: 7,
        endLine: 8,
        comment: "Keep both checks.",
        excerpt: "7  checkOwner();\n8  checkScope();",
      };
      const [file] = await attachments.uploadMany([
        {
          name: "code-review.txt",
          bytes: new TextEncoder().encode(annotation.comment),
          codeReviewAnnotation: annotation,
        },
      ]);
      const message = {
        ...user,
        content: "Please address my feedback.",
        attachments: [
          {
            ...file!,
            codeReviewAnnotation: {
              ...annotation,
              comment: "untrusted UI value",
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
      for await (const _ of wrapped.stream({
        messages: [message],
      } as ModelRequest)) {
        /* Consume the model request. */
      }
      expect(received?.messages[0]?.content).toContain(
        "Please address my feedback.",
      );
      expect(received?.messages[0]?.content).toContain(
        "Diff side: before change\nLines: 7–8",
      );
      expect(received?.messages[0]?.content).toContain(annotation.excerpt);
      expect(received?.messages[0]?.content).toContain("Keep both checks.");
      expect(received?.messages[0]?.content).not.toContain(
        "untrusted UI value",
      );
      expect(message.content).toBe("Please address my feedback.");
      expect(
        (await attachments.resolve([file!.id]))[0]?.codeReviewAnnotation,
      ).toEqual(annotation);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses exact catalog capability unless an explicit per-model override exists", async () => {
    const root = await mkdtemp(join(tmpdir(), "yomni-model-images-"));
    const { client: service, close } = await modelOwnerFixture(root, {
      list: async () => ({
        source: "fixture",
        updatedAt: "",
        models: [
          {
            providerId: "vendor",
            providerName: "Vendor",
            id: "vision",
            name: "Vision",
            input: ["text", "image"],
            output: ["text"],
          },
        ],
      }),
    });
    try {
      const profile = await service.save({
        name: "Vision test",
        protocol: "openai-chat",
        baseUrl: "http://localhost",
        defaultModel: "vision",
        models: ["vision", "unknown"],
        providerId: "vendor",
      });
      expect(await service.supportsImages(profile, "vision")).toBe(true);
      expect(await service.supportsImages(profile, "unknown")).toBe(false);
      await service.save({
        id: profile.id,
        name: profile.name,
        protocol: profile.protocol,
        baseUrl: profile.baseUrl,
        defaultModel: profile.defaultModel,
        models: profile.models,
        providerId: "vendor",
        modelConfigurations: {
          vision: { supportsImages: false },
          unknown: { supportsImages: true },
        },
      });
      expect(await service.supportsImages(profile, "vision")).toBe(false);
      expect(await service.supportsImages(profile, "unknown")).toBe(true);
    } finally {
      await close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
