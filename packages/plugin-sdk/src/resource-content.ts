import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type { ToolContext } from "@anypal/contracts/agent";
import type {
  ResourceContentBytes,
  ResourceContentInput,
  ResourceContentReceipt,
} from "@anypal/contracts/resource-content";
import { FilesystemClient } from "./filesystem";
export * from "@anypal/contracts/resource-content";
/** Workspace bytes are read under this caller's own file authority. */
export class ResourceContentClient {
  constructor(
    private readonly handles: {
      read?: ServiceHandle;
      write?: ServiceHandle;
      presentation?: ServiceHandle;
      files?: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  withScope(scope: ServiceCallScope): ResourceContentClient {
    return new ResourceContentClient(this.handles, scope);
  }
  private handle(name: "read" | "write" | "presentation"): ServiceHandle {
    const handle = this.handles[name];
    if (!handle)
      throw new Error(
        "Enable the content resource provider before using this resource",
      );
    return handle;
  }
  prepare(): Promise<void> {
    return this.handle("write")
      .call("prepare", {}, this.scope)
      .then(() => {});
  }
  save(input: ResourceContentInput): Promise<ResourceContentReceipt> {
    return this.handle("write").call(
      "save",
      input,
      this.scope,
    ) as Promise<ResourceContentReceipt>;
  }
  remove(path: string): Promise<void> {
    return this.handle("write")
      .call("remove", { path }, this.scope)
      .then(() => {});
  }
  async read(
    path: string,
    context?: Pick<ToolContext, "workspacePath">,
  ): Promise<ResourceContentBytes> {
    const managed = (await this.handle("read").call(
      "read",
      { path },
      this.scope,
    )) as ResourceContentBytes | null;
    if (managed) return managed;
    if (!context?.workspacePath || !this.handles.files)
      throw new Error(
        "Choose a resource in the current conversation or workspace",
      );
    const file = await new FilesystemClient(
      this.handles.files,
      this.scope,
    ).readBytes({
      workspacePath: context.workspacePath,
      path,
      maxBytes: 25 * 1024 * 1024,
    });
    return { bytes: file.bytes, mimeType: "application/octet-stream" };
  }
  presentation(path: string): Promise<ResourceContentBytes | null> {
    return this.handle("presentation").call(
      "read",
      { path },
      this.scope,
    ) as Promise<ResourceContentBytes | null>;
  }
}
