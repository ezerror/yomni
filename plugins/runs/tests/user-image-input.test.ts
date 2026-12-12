import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ChatMessage,
  ModelAdapter,
  ModelInputRejection,
  ModelProfile,
  ModelRequest,
} from "@yomni/contracts";
import {
  MODEL_INPUT_MEDIA_LIMIT,
  ModelRequestFailedError,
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

function imageMessage(id: string, content: string) {
  return {
    ...user,
    id,
    content,
    attachments: [{ id, name: `${id}.png`, mimeType: "image/png", size: 2 }],
  };
}

function modelRequest(messages: ModelRequest["messages"]): ModelRequest {
  return {
    sessionId: "session",
    runId: "run",
    signal: new AbortController().signal,
    tools: [],
    messages,
  } as ModelRequest;
}

async function drain(adapter: ModelAdapter, request: ModelRequest) {
  for await (const _ of adapter.stream(request)) {
    /* consume */
  }
}

describe("historical image recovery", () => {
  const source = { image: async (id: string) => ({ ...image, data: id }) };
  const historical = imageMessage("old", "An earlier image");
  const referenced = imageMessage("keep", "An explicitly requested image");
  const newest = imageMessage("new", "Compare with attachment:keep.");

  it("restores one reference from outside the compacted request while protecting current uploads", async () => {
    const requests: ModelRequest[] = [];
    const wrapped = withUserImages(
      {
        async *stream(request) {
          requests.push(request);
          yield { type: "completed" };
        },
      },
      source,
    );
    const report: ChatMessage = {
      ...user,
      id: "report",
      delegationReport: {
        name: "Fixture",
        status: "completed",
        report: "Complete",
        sessionId: "session" as ModelRequest["sessionId"],
        parentRunId: "run" as ModelRequest["runId"],
      },
    };
    const request = modelRequest([historical, newest, report]);
    const history = [referenced, ...request.messages];
    const plan = wrapped.planUserImages!(request, history);
    await drain(wrapped, {
      ...request,
      userImages: { ...plan, selected: plan.protected },
    });
    expect(
      requests[0]?.messages.map(
        ({ images }) => images?.map(({ data }) => data) ?? [],
      ),
    ).toEqual([[], ["new", "keep"], []]);
    expect(referenced).not.toHaveProperty("images");
    expect(
      request.messages.find(({ id }) => id === newest.id)?.images,
    ).toBeUndefined();
  });

  it.each<ModelInputRejection>(["image-count", "payload-size"])(
    "retries a confirmed %s rejection once and keeps the current media for subsequent model calls",
    async (inputRejection) => {
      const requests: ModelRequest[] = [];
      const adapter = withUserImages(
        {
          async *stream(request) {
            requests.push(request);
            if (requests.length === 1)
              throw new ModelRequestFailedError("rejected", "Rejected", {
                inputRejection,
              });
            yield { type: "completed" };
          },
        },
        source,
      );
      const earlierReference = { ...referenced, id: "earlier-mention" };
      const messages = [historical, earlierReference, referenced, newest];
      const request = modelRequest(messages);
      const original = structuredClone(messages);
      const tryConsume = vi.fn(() => true);
      const recovery = {
        limit: 2,
        used: 0,
        tryConsume,
        resetAfterSuccess: vi.fn(),
      };

      await drain(adapter, { ...request, recovery });
      await drain(adapter, { ...request, recovery });
      await drain(adapter, {
        ...request,
        runId: "next-run" as ModelRequest["runId"],
      });

      const layout = requests.map(({ messages }) =>
        messages.map((message) => message.images?.map(({ data }) => data) ?? []),
      );
      expect(layout).toEqual([
        [["old"], ["keep"], ["keep"], ["new"]],
        [[], [], ["keep"], ["new"]],
        [[], [], ["keep"], ["new"]],
        [["old"], ["keep"], ["keep"], ["new"]],
      ]);
      expect(requests[1]?.messages.map(({ attachments }) => attachments)).toEqual(
        original.map(({ attachments }) => attachments),
      );
      expect(requests[1]?.messages[0]?.content).toBe(historical.content);
      expect(requests[1]?.messages[3]?.content).toContain(newest.content);
      expect(messages).toEqual(original);
      expect(tryConsume).toHaveBeenCalledExactlyOnceWith("transport");
    },
  );

  it.each([
    {
      name: "unclassified rejection",
      acceptance: "rejected" as const,
      inputRejection: undefined,
      emitted: false,
    },
    {
      name: "unknown acceptance",
      acceptance: "unknown" as const,
      inputRejection: "image-count" as const,
      emitted: false,
    },
    {
      name: "failure after a tool event",
      acceptance: "rejected" as const,
      inputRejection: "image-count" as const,
      emitted: true,
    },
  ])("does not retry $name", async ({ acceptance, inputRejection, emitted }) => {
    const rejection = new ModelRequestFailedError(acceptance, "Rejected", {
      inputRejection,
    });
    const stream = vi.fn<ModelAdapter["stream"]>(async function* () {
      if (emitted)
        yield { type: "tool-call", id: "call", name: "tool", input: {} };
      throw rejection;
    });
    await expect(
      drain(withUserImages({ stream }, source), modelRequest([historical, newest])),
    ).rejects.toBe(rejection);
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it.each([
    { hasHistory: false, allowRetry: true, attempts: 1 },
    { hasHistory: true, allowRetry: true, attempts: 2 },
    { hasHistory: true, allowRetry: false, attempts: 1 },
  ])(
    "guides the caller after a media limit with history=$hasHistory and budget=$allowRetry",
    async ({ hasHistory, allowRetry, attempts }) => {
      const rejection = new ModelRequestFailedError("rejected", "Rejected", {
        inputRejection: "payload-size",
      });
      const stream = vi.fn<ModelAdapter["stream"]>(async function* () {
        throw rejection;
      });
      const messages = hasHistory ? [historical, newest] : [newest];
      const request = {
        ...modelRequest(messages),
        recovery: {
          limit: 1,
          used: Number(!allowRetry),
          tryConsume: vi.fn(() => allowRetry),
          resetAfterSuccess: vi.fn(),
        },
      };
      await expect(
        drain(withUserImages({ stream }, source), request),
      ).rejects.toThrow(MODEL_INPUT_MEDIA_LIMIT);
      expect(stream).toHaveBeenCalledTimes(attempts);
    },
  );
});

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

  it("passes question images as pixels while preserving structured answers and file scope", async () => {
    const source = { image: vi.fn(async () => image) };
    const question = { ...imageMessage("chosen", JSON.stringify({responses:[{questionId:"first", attachments:[{id:"chosen"}]}]})), role:"tool" as const, toolCallId:"ask" };
    const unrelated = { ...question, id:"other", content:JSON.stringify({attachments:[{id:"forged"}]}),attachments:[] };
    let received:ModelRequest | undefined;
    const adapter = withUserImages({ async *stream(request) { received=request; yield {type:"completed"}; } },source);
    await drain(adapter,modelRequest([user,question,unrelated]));
    expect(received?.messages[1]).toMatchObject({content:question.content,images:[image]});
    expect(received?.messages[2]?.images).toBeUndefined();
    expect(source.image).toHaveBeenCalledExactlyOnceWith("chosen");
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
