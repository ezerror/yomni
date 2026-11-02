import type { ServiceHandle, ServiceCallScope } from "@anypal/contracts/plugin";
import type { BrowserAnnotationMetadata } from "@anypal/contracts";
import type {
  Attachment,
  AttachmentExtraction,
  AttachmentFile,
  AttachmentBytes,
  AttachmentTextPage,
  AttachmentUpload,
  AttachmentMaterialScope,
  ToolImage,
} from "@anypal/contracts/attachments";
export * from "@anypal/contracts/attachments";

export interface AttachmentHandles {
  readonly content?: ServiceHandle | undefined;
  readonly catalog?: ServiceHandle | undefined;
  readonly uploads?: ServiceHandle | undefined;
  readonly imports?: ServiceHandle | undefined;
  readonly materialsRead?: ServiceHandle | undefined;
  readonly materialsWrite?: ServiceHandle | undefined;
}
/** Typed public-handle consumer. It owns no storage, cache or worker. */
export class AttachmentClient {
  constructor(
    private readonly handles: AttachmentHandles,
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope): AttachmentClient {
    return new AttachmentClient(this.handles, {
      ...this.scope,
      ...scope,
      ...(this.scope?.signal && scope.signal
        ? { signal: AbortSignal.any([this.scope.signal, scope.signal]) }
        : {}),
    });
  }
  private call<T>(
    alias: keyof AttachmentHandles,
    method: string,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const handle = this.handles[alias];
    if (!handle)
      return Promise.reject(
        new Error(
          "Enable the attachment content provider to use this operation",
        ),
      );
    return handle.call(method, input, {
      ...this.scope,
      ...(signal ? { signal } : {}),
    }) as Promise<T>;
  }
  clone(id: string): Promise<Attachment> {
    return this.call("content", "clone", { id });
  }
  remove(ids: readonly string[]): Promise<void> {
    return this.call("content", "remove", { ids });
  }
  get(id: string): Promise<AttachmentFile> {
    return this.call("catalog", "get", { id });
  }
  bytes(id: string): Promise<AttachmentBytes> {
    return this.call("catalog", "bytes", { id });
  }
  resolve(ids: readonly string[] = []): Promise<Attachment[]> {
    return this.call("catalog", "resolve", { ids });
  }
  image(id: string): Promise<ToolImage> {
    return this.call("catalog", "image", { id });
  }
  read(
    id: string,
    offset = 0,
    signal?: AbortSignal,
  ): Promise<AttachmentTextPage> {
    return this.call("catalog", "read", { id, offset }, signal);
  }
  extract(id: string, signal?: AbortSignal): Promise<AttachmentExtraction> {
    return this.call("catalog", "extract", { id }, signal);
  }
  upload(
    name: string,
    bytes: Uint8Array,
    previewText?: string,
    browserAnnotation?: BrowserAnnotationMetadata,
    mimeType?: string,
  ): Promise<Attachment> {
    return this.call("uploads", "upload", {
      name,
      bytes,
      ...(previewText === undefined ? {} : { previewText }),
      ...(browserAnnotation === undefined ? {} : { browserAnnotation }),
      ...(mimeType === undefined ? {} : { mimeType }),
    });
  }
  uploadMany(files: readonly AttachmentUpload[]): Promise<Attachment[]> {
    return this.call("uploads", "uploadMany", { files });
  }
  importFile(path: string): Promise<Attachment> {
    return this.call("imports", "importFile", { path });
  }
  importFiles(paths: readonly string[]): Promise<Attachment[]> {
    return this.call("imports", "importFiles", { paths });
  }
  uploadMaterials(
    scope: AttachmentMaterialScope,
    files: readonly Pick<AttachmentUpload, "name" | "bytes">[],
  ): Promise<Attachment[]> {
    return this.call("materialsWrite", "upload", { scope, files });
  }
  resolveMaterials(
    scope: AttachmentMaterialScope,
    ids: readonly string[],
  ): Promise<Attachment[]> {
    return this.call("materialsRead", "resolve", { scope, ids });
  }
  extractMaterial(
    scope: AttachmentMaterialScope,
    id: string,
    signal?: AbortSignal,
  ): Promise<AttachmentExtraction> {
    return this.call("materialsRead", "extract", { scope, id }, signal);
  }
}
