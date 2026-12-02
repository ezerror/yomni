import { contentStorage, storageGate } from "./storage";
import { resourceServices } from "./resource-services";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { z } from "zod";
import type {
  PluginModule,
  PluginServiceMethod,
  ServiceCallContext,
} from "@yomni/contracts";
import {
  ATTACHMENT_CONTENT_CONTRACT,
  ATTACHMENT_CATALOG_CONTRACT,
  ATTACHMENT_UPLOADS_CONTRACT,
  ATTACHMENT_IMPORTS_CONTRACT,
  ATTACHMENT_MATERIALS_READ_CONTRACT,
  ATTACHMENT_MATERIALS_WRITE_CONTRACT,
} from "@yomni/contracts/attachments";
import { AttachmentService } from "./attachment-service";
import { AttachmentTextClient } from "./attachment-text-client";
import { AttachmentReader } from "./attachment-reader";
import { annotationSchema, codeReviewAnnotationSchema } from "./attachment-schema";

const id = z.string().uuid();
const target = z.object({ id }).strict();
const ids = z.object({ ids: z.array(id) }).strict();
const file = z
  .object({
    name: z.string().min(1).max(255),
    bytes: z.instanceof(Uint8Array),
    previewText: z.string().max(120).optional(),
    mimeType: z.string().max(200).optional(),
    browserAnnotation: annotationSchema.optional(),
    codeReviewAnnotation: codeReviewAnnotationSchema.optional(),
  })
  .strict();
const materialScope = z
  .object({
    owner: z.string().min(1).max(200),
    projectId: z.string().min(1).max(200).optional(),
  })
  .strict();
const material = (
  scope: z.infer<typeof materialScope>,
  context: ServiceCallContext,
) => {
  if (
    context.caller !== "host" &&
    (scope.owner !== context.caller || scope.projectId !== context.projectId)
  )
    throw new Error("Material outside source scope");
  return scope;
};

/** The package owns its data, bounded cache and actual worker processes. */
export const activate: PluginModule["activate"] = async (host) => {
  const root = join(host.storagePath, "attachments");
  await mkdir(root, { recursive: true });
  const worker = new AttachmentTextClient(
    join(__dirname, "attachment-text.worker.cjs"),
  );
  const attachments = new AttachmentService(root, (metadata, bytes, signal) =>
    worker.extract(metadata, bytes, signal),
  );
  const reader = new AttachmentReader(attachments, host.providers, host.services);
  const calls = new Set<Promise<unknown>>();
  let closed = false;
  host.lifetime.finalize(async () => {
    await Promise.allSettled([...calls]);
  });
  host.lifetime.defer(async () => {
    closed = true;
    await worker.close();
    await Promise.allSettled([...calls]);
    attachments.clearCache();
  });
  const method = (
    permissions: readonly string[],
    call: PluginServiceMethod["call"],
    timeoutMs?: number,
  ): PluginServiceMethod => ({
    requiredPermissions: permissions,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    async call(input, context) {
      context.signal.throwIfAborted();
      if (closed) throw new Error("Attachment content provider is closed");
      const pending = Promise.resolve().then(() => call(input, context));
      calls.add(pending);
      try {
        return await pending;
      } finally {
        calls.delete(pending);
      }
    },
  });
  const read = (call: PluginServiceMethod["call"], timeoutMs?: number) =>
    method(["yomni.fs.read"], call, timeoutMs);
  const write = (call: PluginServiceMethod["call"]) =>
    method(["yomni.fs.write"], call);
  const materialRead = async (
    input: unknown,
    context: ServiceCallContext,
    extract: boolean,
  ) => {
    if (!extract) {
      const value = z
        .object({ scope: materialScope, ids: z.array(id) })
        .strict()
        .parse(input);
      return attachments.resolveMaterials(
        material(value.scope, context),
        value.ids,
      );
    }
    const value = z.object({ scope: materialScope, id }).strict().parse(input);
    const scope = material(value.scope, context);
    await attachments.resolveMaterials(scope, [value.id]);
    const result = await reader.extract(value.id, context);
    await attachments.resolveMaterials(scope, [value.id]);
    return result;
  };
  return {
    services: storageGate()({
      "yomni.content.storage": contentStorage(host.storagePath, () =>
        attachments.clearCache(),
      ),
      ...resourceServices(host, attachments),
      "yomni.content.attachments": {
        ...ATTACHMENT_CONTENT_CONTRACT,
        methods: {
          clone: method(["yomni.fs.read", "yomni.fs.write"], async (input) =>
            attachments.clone(target.parse(input).id),
          ),
          remove: write(async (input) =>
            attachments.remove(ids.parse(input).ids),
          ),
        },
      },
      "yomni.content.catalog": {
        ...ATTACHMENT_CATALOG_CONTRACT,
        methods: {
          get: read(async (input) => attachments.get(target.parse(input).id)),
          resolve: read(async (input) =>
            attachments.resolve(ids.parse(input).ids),
          ),
          image: read(async (input) =>
            attachments.image(target.parse(input).id),
          ),
          bytes: read(async (input) =>
            attachments.bytes(target.parse(input).id),
          ),
          read: read(async (input, context) => {
            const value = z
              .object({ id, offset: z.number().int().nonnegative().optional() })
              .strict()
              .parse(input);
            return reader.read(value.id, context, value.offset);
          }, 300_000),
          extract: read(
            async (input, context) =>
              reader.extract(target.parse(input).id, context),
            300_000,
          ),
        },
      },
      "yomni.content.uploads": {
        ...ATTACHMENT_UPLOADS_CONTRACT,
        methods: {
          upload: write(async (input) => {
            const value = file.parse(input);
            return attachments.upload(
              value.name,
              value.bytes,
              value.previewText,
              value.browserAnnotation as
                | import("@yomni/contracts").BrowserAnnotationMetadata
                | undefined,
              value.mimeType,
              value.codeReviewAnnotation,
            );
          }),
          uploadMany: write(async (input) =>
            attachments.uploadMany(
              z
                .object({ files: z.array(file) })
                .strict()
                .parse(input).files,
            ),
          ),
        },
      },
      "yomni.content.imports": {
        ...ATTACHMENT_IMPORTS_CONTRACT,
        methods: {
          importFile: method(
            ["yomni.fs.read", "yomni.fs.write"],
            async (input) =>
              attachments.importFile(
                z
                  .object({ path: z.string().min(1) })
                  .strict()
                  .parse(input).path,
              ),
          ),
          importFiles: method(
            ["yomni.fs.read", "yomni.fs.write"],
            async (input) =>
              attachments.importFiles(
                z
                  .object({ paths: z.array(z.string().min(1)) })
                  .strict()
                  .parse(input).paths,
              ),
          ),
        },
      },
      "yomni.content.materials.read": {
        ...ATTACHMENT_MATERIALS_READ_CONTRACT,
        methods: {
          resolve: read(async (input, context) =>
            materialRead(input, context, false),
          ),
          extract: read(
            async (input, context) => materialRead(input, context, true),
            300_000,
          ),
        },
      },
      "yomni.content.materials.write": {
        ...ATTACHMENT_MATERIALS_WRITE_CONTRACT,
        methods: {
          upload: write(async (input, context) => {
            const value = z
              .object({
                scope: materialScope,
                files: z.array(file.pick({ name: true, bytes: true })),
              })
              .strict()
              .parse(input);
            return attachments.uploadMaterials(
              material(value.scope, context),
              value.files,
            );
          }),
        },
      },
    }),
  };
};
