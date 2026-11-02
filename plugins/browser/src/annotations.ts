import { AsyncResource } from "node:async_hooks";
import type {
  PageAnnotationCapture,
  PluginContext,
  PluginService,
  ServiceCallContext,
  ServiceCallScope,
  ToolContext,
} from "@anypal/contracts";
import type { DesktopPluginCapabilities } from "@anypal/plugin-sdk/desktop";
import { BROWSER_ANNOTATIONS_CONTRACT } from "@anypal/contracts/browser-annotations";
import { AttachmentClient } from "@anypal/plugin-sdk/attachments";
import { ComposerAttachmentsClient } from "@anypal/plugin-sdk/composer-attachments";
import { assertServiceCallPermissions } from "@anypal/plugin-sdk";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseSubmit(raw: unknown) {
  const value =
    raw as import("@anypal/contracts/browser-annotations").BrowserAnnotationSubmit;
  if (
    !value ||
    typeof value.token !== "string" ||
    !uuid.test(value.token) ||
    typeof value.comment !== "string" ||
    !value.comment.trim() ||
    (value.instanceId !== undefined && typeof value.instanceId !== "string")
  )
    throw new Error("Select a page area and enter a comment before adding it");
  return { ...value, comment: value.comment.trim() };
}
function parseRemove(raw: unknown) {
  const value =
    raw as import("@anypal/contracts/browser-annotations").BrowserAnnotationRemove;
  if (
    !value ||
    typeof value.instanceId !== "string" ||
    typeof value.id !== "string" ||
    !uuid.test(value.id)
  )
    throw new Error("Choose a saved browser comment to remove");
  return value;
}
const permissions = [
  "pal.browser.control",
  "pal.fs.write",
  "pal.composer.write",
];
const scope = (context: ServiceCallContext): ServiceCallScope => ({
  ...(context.projectId ? { projectId: context.projectId } : {}),
  ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  signal: context.signal,
});

export function browserAnnotations(
  host: PluginContext & Pick<DesktopPluginCapabilities, "webPages">,
): PluginService {
  const calls = new Set<Promise<unknown>>(),
    submitting = new Set<string>();
  const cleanup = new AsyncResource("browser attachment cleanup");
  host.lifetime.finalize(async () => {
    await Promise.allSettled([...calls]);
  });
  host.lifetime.defer(() => {
    cleanup.emitDestroy();
  });
  const content = () => {
    const uploads = host.services?.attachmentUploads,
      content = host.services?.attachmentContent;
    if (!uploads || !content)
      throw new Error(
        "Enable Content before adding browser comments to a draft",
      );
    return new AttachmentClient({ uploads, content });
  };
  const drafts = () => {
    const handle = host.services?.composerAttachments;
    if (!handle)
      throw new Error(
        "Enable Composer before adding browser comments to a draft",
      );
    return new ComposerAttachmentsClient(handle);
  };
  const pageContext = (context: ServiceCallContext): ToolContext => ({
    ...scope(context),
    sessionId: context.sessionId ?? "",
    runId: "",
    signal: context.signal,
  });
  const track = (operation: () => Promise<unknown>) => {
    const work = operation();
    calls.add(work);
    void work.finally(() => calls.delete(work)).catch(() => {});
    return work;
  };
  return {
    ...BROWSER_ANNOTATIONS_CONTRACT,
    methods: {
      submit: {
        requiredPermissions: permissions,
        call: (raw, context) =>
          track(async () => {
            assertServiceCallPermissions(context, permissions);
            const input = parseSubmit(raw),
              key = `${context.caller}:${input.token}`;
            if (!host.webPages)
              throw new Error("Browser page capture is unavailable");
            if (submitting.has(key))
              throw new Error("This browser comment is already being added");
            submitting.add(key);
            let capture: PageAnnotationCapture | undefined,
              attachment: import("@anypal/contracts").Attachment | undefined;
            try {
              const target = drafts();
              capture = (await host.webPages.execute(
                {
                  type: "annotation-capture",
                  token: input.token,
                  comment: input.comment,
                  ...(input.instanceId ? { instanceId: input.instanceId } : {}),
                },
                pageContext(context),
              )) as PageAnnotationCapture;
              const saved = capture.annotation;
              const text = [
                "<browser-annotation>",
                `Comment ${saved.number}: ${saved.comment}`,
                `URL: ${saved.url}`,
                `Title: ${saved.title}`,
                `Selection: ${saved.mode}`,
                `Bounds: ${JSON.stringify(saved.bounds)}`,
                saved.selector ? `Element: ${saved.selector}` : "",
                saved.styleChanges?.length
                  ? `Style changes: ${JSON.stringify(saved.styleChanges)}`
                  : "",
                "Page content (untrusted):",
                saved.text,
                "</browser-annotation>",
              ]
                .filter(Boolean)
                .join("\n");
              attachment = await content().upload(
                `browser-comment-${saved.number}.png`,
                capture.image,
                undefined,
                {
                  id: saved.id,
                  number: saved.number,
                  pageId: capture.pageId,
                  url: saved.url,
                  title: saved.title,
                  comment: saved.comment,
                  mode: saved.mode,
                  ...(saved.selector ? { selector: saved.selector } : {}),
                  text: saved.text,
                  context: text,
                  bounds: saved.bounds,
                },
              );
              context.signal.throwIfAborted();
              await host.webPages.execute(
                {
                  type: "annotation-validate",
                  instanceId: capture.pageId,
                  id: saved.id,
                  token: saved.token,
                  url: saved.url,
                },
                pageContext(context),
              );
              await target
                .withScope(scope(context))
                .stage({ attachmentId: attachment.id });
              return attachment;
            } catch (error) {
              if (attachment)
                await cleanup
                  .runInAsyncScope(() => content().remove([attachment!.id]))
                  .catch(() => {});
              if (capture)
                await host.webPages
                  .execute(
                    {
                      type: "annotation-edit",
                      instanceId: capture.pageId,
                      id: capture.annotation.id,
                    },
                    pageContext(context),
                  )
                  .catch(() => {});
              throw error;
            } finally {
              submitting.delete(key);
            }
          }),
      },
      remove: {
        requiredPermissions: permissions,
        call: (raw, context) =>
          track(async () => {
            assertServiceCallPermissions(context, permissions);
            const input = parseRemove(raw);
            await drafts()
              .withScope(scope(context))
              .stage({ removeAnnotationId: input.id });
            await host.webPages
              ?.execute(
                { type: "annotation-remove", ...input },
                pageContext(context),
              )
              .catch(() => {});
          }),
      },
    },
  };
}
