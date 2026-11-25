import { randomUUID } from "node:crypto";
import type {
  CodeReviewAnnotation,
  PluginContext,
  PluginService,
  ServiceCallContext,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import {
  AttachmentClient,
  formatCodeReviewAnnotation,
} from "@yomni/plugin-sdk/attachments";
import { ComposerAttachmentsClient } from "@yomni/plugin-sdk/composer-attachments";
import type { WorkspaceChangeReview } from "./run-changes";

export type AnnotationSelection = Pick<
  CodeReviewAnnotation,
  "side" | "startLine" | "endLine"
>;
export type SaveAnnotation = AnnotationSelection & {
  runId: string;
  path: string;
  comment: string;
  replacement?: { id: string; attachmentId: string };
};

const savePermissions = ["yomni.fs.write", "yomni.composer.write"];
const removePermissions = ["yomni.composer.write"];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function saveInput(raw: unknown): SaveAnnotation {
  const input = raw as SaveAnnotation;
  if (
    !input ||
    typeof input.runId !== "string" ||
    !input.runId ||
    input.runId.length > 200 ||
    typeof input.path !== "string" ||
    !input.path ||
    input.path.length > 2000 ||
    (input.side !== "before" && input.side !== "after") ||
    !Number.isSafeInteger(input.startLine) ||
    input.startLine < 1 ||
    !Number.isSafeInteger(input.endLine) ||
    input.endLine < input.startLine ||
    typeof input.comment !== "string" ||
    input.comment.length > 4000 ||
    (input.replacement !== undefined &&
      (!input.replacement ||
        !uuid.test(input.replacement.id) ||
        !uuid.test(input.replacement.attachmentId)))
  )
    throw new Error("Choose valid review lines and feedback");
  return input;
}

export class ReviewAnnotations {
  constructor(
    private readonly host: PluginContext,
    private readonly changes: WorkspaceChangeReview,
  ) {}

  private drafts(context: ServiceCallContext) {
    const handle = this.host.services?.composerAttachments;
    if (!handle || !context.sessionId)
      throw new Error(
        "Open a conversation with Composer enabled before adding feedback",
      );
    const { projectId, sessionId, signal } = context;
    return new ComposerAttachmentsClient(handle, {
      projectId,
      sessionId,
      signal,
    });
  }

  service(): PluginService {
    return {
      contract: "yomni.git.review-annotations",
      apiVersion: 1,
      methods: {
        available: {
          requiredPermissions: savePermissions,
          call: async (_input, context) => {
            assertServiceCallPermissions(context, savePermissions, {
              readOnly: true,
            });
            return !!(
              context.sessionId &&
              this.host.services?.composerAttachments &&
              this.host.services.attachmentUploads &&
              this.host.services.attachmentContent
            );
          },
        },
        save: {
          requiredPermissions: savePermissions,
          call: async (input, context) => {
            assertServiceCallPermissions(context, savePermissions);
            return this.save(saveInput(input), context);
          },
        },
        remove: {
          requiredPermissions: removePermissions,
          call: async (input, context) => {
            assertServiceCallPermissions(context, removePermissions);
            const id = (input as { id?: unknown } | undefined)?.id;
            if (typeof id !== "string" || !uuid.test(id))
              throw new Error("Choose a review annotation");
            await this.drafts(context).stage({ removeAnnotationId: id });
            return { removed: true };
          },
        },
      },
    };
  }

  private async save(input: SaveAnnotation, context: ServiceCallContext) {
    const drafts = this.drafts(context);
    const review = await this.changes.load(
      { projectId: context.projectId, sessionId: context.sessionId! },
      input.runId,
    );
    const file = review.files.find((item) => item.path === input.path);
    const source = input.side === "before" ? file?.before : file?.after;
    const comment = input.comment.trim();
    if (!file || file.unavailable || !source || !comment)
      throw new Error("Choose a text change and enter feedback");
    const lines =
      source.replace(/\r\n?/g, "\n").match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const { startLine, endLine } = input;
    if (startLine > endLine || endLine > lines.length)
      throw new Error("The selected lines are unavailable in this turn");
    const start = Math.max(0, startLine - 4);
    const excerpt = lines
      .slice(start, Math.min(endLine + 3, start + 200))
      .map(
        (line, offset) => `${start + offset + 1}  ${line.replace(/\n$/, "")}`,
      )
      .join("\n")
      .slice(0, 8000);
    const annotation: CodeReviewAnnotation = {
      id: input.replacement?.id ?? randomUUID(),
      panelId: "yomni.git.panel",
      runId: review.runId,
      path: file.path,
      side: input.side,
      startLine,
      endLine,
      comment,
      excerpt,
    };
    const uploads = this.host.services?.attachmentUploads;
    const content = this.host.services?.attachmentContent;
    if (!uploads || !content)
      throw new Error("Enable Content to save feedback");
    const scope = {
      projectId: context.projectId,
      sessionId: context.sessionId,
    };
    const attachments = new AttachmentClient({ uploads, content }, scope);
    context.signal.throwIfAborted();
    const [saved] = await attachments
      .withScope({ signal: context.signal })
      .uploadMany([
        {
          name: "code-review.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode(
            formatCodeReviewAnnotation(annotation),
          ),
          codeReviewAnnotation: annotation,
        },
      ]);
    if (!saved) throw new Error("The review attachment could not be saved");
    try {
      await drafts.stage({
        attachmentId: saved.id,
        ...(input.replacement
          ? { replaceAttachmentId: input.replacement.attachmentId }
          : {}),
      });
    } catch (cause) {
      await attachments.remove([saved.id]).catch(() => {});
      throw cause;
    }
    return { saved: true };
  }
}
