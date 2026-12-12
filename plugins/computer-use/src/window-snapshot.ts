import { AttachmentClient } from "@yomni/plugin-sdk/attachments";
import { ComposerAttachmentsClient } from "@yomni/plugin-sdk/composer-attachments";
import type { PluginContext, ToolContext } from "@yomni/contracts";
import type { ComputerService } from "./service";
import type { normalizeResult } from "./result";

export const snapshotPanel = "yomni.computer-use.snapshot-panel";
export const snapshotPermissions = [
  "yomni.process.spawn",
  "yomni.storage.read",
  "yomni.fs.write",
  "yomni.composer.write",
] as const;
type WindowEntry = { pid: number; window_id: number; title: string };
type SnapshotResult = ReturnType<typeof normalizeResult>;

function windowEntry(value: unknown): value is WindowEntry {
  if (!value || typeof value !== "object") return false;
  const window = value as Partial<WindowEntry>;
  return (
    Number.isSafeInteger(window.pid) &&
    Number(window.pid) > 0 &&
    Number.isSafeInteger(window.window_id) &&
    Number(window.window_id) > 0 &&
    typeof window.title === "string" &&
    !!window.title.trim()
  );
}

export function windowSnapshots(
  runtime: Pick<ComputerService, "execute">,
  host: PluginContext,
) {
  async function observe(
    operation: string,
    args: Record<string, unknown>,
    context: ToolContext,
  ) {
    const result = (await runtime.execute(
      "observe",
      { operation, arguments: args },
      context,
    )) as SnapshotResult;
    if (result.isError)
      throw new Error("Refresh the window list and select the window again.");
    return result;
  }
  async function list(context: ToolContext): Promise<WindowEntry[]> {
    const { data } = await observe(
      "list_windows",
      { on_screen_only: true },
      context,
    );
    if (!Array.isArray(data.windows))
      throw new Error("Windows could not be listed.");
    return data.windows
      .filter(windowEntry)
      .map(({ pid, window_id, title }) => ({ pid, window_id, title }));
  }
  async function capture(input: unknown, context: ToolContext) {
    const { pid, window_id, includeText } = input as Partial<WindowEntry> & {
      includeText?: boolean;
    };
    const selected = (await list(context)).find(
      (item) => item.pid === pid && item.window_id === window_id,
    );
    if (!selected) throw new Error("Select an open window.");
    const services = host.services;
    if (
      !services?.attachmentUploads ||
      !services.attachmentContent ||
      !services.composerAttachments ||
      (includeText && !services.draftEdits)
    )
      throw new Error("Enable Attachments and Composer, then try again.");
    const result = await observe(
      "get_window_state",
      {
        pid,
        window_id,
        tree_format: "elements",
        include_screenshot: true,
        max_image_dimension: 1600,
        max_elements: includeText ? 250 : 1,
      },
      context,
    );
    const image = result.images?.[0];
    if (!image)
      throw new Error("The selected window did not provide an image.");
    const scope = {
      projectId: context.projectId,
      sessionId: context.sessionId || undefined,
      signal: context.signal,
    };
    const attachments = new AttachmentClient(
      {
        uploads: services.attachmentUploads,
        content: services.attachmentContent,
      },
      scope,
    );
    const ext =
      image.mimeType === "image/png"
        ? "png"
        : image.mimeType === "image/jpeg"
          ? "jpg"
          : "webp";
    const name =
      (selected.title
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
        .trim()
        .slice(0, 100) || "Window") +
      "." +
      ext;
    const attachment = await attachments.upload(
      name,
      new Uint8Array(Buffer.from(image.data, "base64")),
      undefined,
      undefined,
      image.mimeType,
    );
    try {
      await new ComposerAttachmentsClient(
        services.composerAttachments,
        scope,
      ).stage({ attachmentId: attachment.id });
    } catch (error) {
      await attachments.remove([attachment.id]).catch(() => {});
      throw error;
    }
    if (includeText) {
      const elements: unknown[] = Array.isArray(result.data.elements)
        ? result.data.elements
        : [];
      const lines = new Set<string>();
      for (const element of elements) {
        if (!element || typeof element !== "object") continue;
        const { label, value } = element as {
          label?: unknown;
          value?: unknown;
        };
        for (const part of [label, value]) {
          if (
            typeof part === "string" &&
            part.trim() &&
            part.trim() !== selected.title.trim()
          ) {
            lines.add(part.trim());
          }
        }
      }
      if (!lines.size) return { status: "noText" };
      try {
        await services.draftEdits!.call(
          "apply",
          { text: [selected.title, ...lines].join("\n").slice(0, 96000) },
          scope,
        );
      } catch {
        return { status: "textFailed" };
      }
    }
    return { status: "staged" };
  }
  return { list, capture };
}
