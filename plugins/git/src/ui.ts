import type { PluginContext } from "@yomni/contracts/plugin";
import type { DesktopPluginCapabilities } from "@yomni/plugin-sdk/desktop";

import { reviewTranslator, dictionaries } from "./i18n";
import type { PluginRegistration } from "@yomni/plugin-sdk";
import type { ReviewCommands } from "./commands/review";
import type { WorkspaceChangeReview } from "./run-changes";
import manifest from "../yomni-manifest.json";

type DomainPluginContext = PluginContext & DesktopPluginCapabilities;
export function registerReviewPanel(
  yomni: PluginRegistration<DomainPluginContext>,
  commands: ReviewCommands,
  changes: WorkspaceChangeReview,
) {
  yomni.ui.renderer({
    id: "yomni.git.panel",
    scope: "conversation",
    hostRenderer: "review",
    messagePresentation: true,
    messageRenderer: "message",
    restoreVersion: 1,
    prepareOnRestore: { resources: true, commands: ["yomni.files.open"] },
    commands: [
      ...manifest.declarations.provides.commands
        .filter(({ id }) => id.startsWith("yomni.git.review.") || id === "yomni.git.project.open" || id === "yomni.git.project.load")
        .map(({ id }) => id),
      "yomni.clipboard.write",
      "yomni.files.open",
    ],
    commandLimits: {
      maxInputChars: 8000,
      maxResultChars: 10000000,
      maxResultValues: 120000,
      timeoutMs: 150000,
    },
    viewLimits: { maxChars: 10000000, maxValues: 120000 },
    launcher: {
      title: reviewTranslator("en")("review.title"),
      icon: "git-diff",
      locales: Object.fromEntries(
        Object.keys(dictionaries).map((locale) => [
          locale,
          { title: reviewTranslator(locale)("review.title") },
        ]),
      ),
    },
    requiredPermissions: [
      "yomni.fs.read",
      "yomni.process.spawn",
      "yomni.clipboard.write",
    ],
    async render(request, context, execution) {
      if (!execution) throw new Error("Host command execution unavailable");
      const resource = request.resource
        ? (JSON.parse(request.resource) as {
            preview?: boolean;
            runId?: string;
            path?: string;
            annotation?: import("./review-annotations").AnnotationSelection & { id: string; edit?: boolean };
          })
        : undefined;
      const data =
        request.presentation === "message"
          ? await commands.card(resource ?? {}, execution)
          : resource?.preview === true
            ? await commands.preview(resource, execution)
            : await commands.load({}, execution);
      return {
        title: resource && "repositoryId" in resource && typeof resource.repositoryId === "string" && "fileBase" in data && typeof data.fileBase === "string"
          ? data.fileBase.split(/[\\/]/).filter(Boolean).at(-1) ?? reviewTranslator(request.locale)("review.title")
          : reviewTranslator(request.locale)("review.title"),
        children: [],
        data: {
          ...data,
          ...(resource?.path && resource.annotation ? { annotation: resource.annotation } : {}),
          reviewScope: JSON.stringify([
            execution.context.projectId,
            execution.context.sessionId,
            ...(resource && "repositoryId" in resource ? [resource.repositoryId] : []),
          ]),
        },
      };
    },
  });
  yomni.ui.renderer({
    id: "yomni.git.indicator",
    workModes: ["coding"],
    beforeComposerLayout: "floating",
    hostRenderer: "indicator",
    actions: ["open"],
    requiredPermissions: ["yomni.fs.read"],
    async act(action, context) {
      const review = changes.activeReview(context.sessionId);
      if (
        action.id !== "open" ||
        !review ||
        review.projectId !== context.projectId ||
        review.runId !== action.value ||
        !yomni.context.panels
      )
        return;
      await yomni.context.panels.open(
        "yomni.git.panel",
        JSON.stringify({ runId: review.runId }),
        context,
      );
    },
    async render(_request, context) {
      const review = changes.activeReview(context.sessionId);
      const active =
        review?.projectId === context.projectId ? review : undefined;
      const pending = active?.pending ?? [];
      const displayedFiles = new Map(
        active?.files.map(({ path, added, removed }) => [
          path,
          { path, added, removed },
        ]) ?? [],
      );
      for (const file of pending) {
        const committed = displayedFiles.get(file.path);
        displayedFiles.set(file.path, {
          path: file.path,
          added: (committed?.added ?? 0) + file.added,
          removed: (committed?.removed ?? 0) + file.removed,
        });
      }
      return {
        title: active ? "本轮改动" : "",
        hidden: !active?.files.length && !pending.length,
        children: [],
        data: active
          ? {
              kind: "indicator",
              reviewScope: JSON.stringify([
                context.projectId,
                context.sessionId,
              ]),
              runId: active.runId,
              files: [...displayedFiles.values()],
              pendingPaths: pending.map((file) => file.path),
              added:
                active.added +
                pending.reduce((sum, file) => sum + file.added, 0),
              removed:
                active.removed +
                pending.reduce((sum, file) => sum + file.removed, 0),
            }
          : { kind: "indicator", files: [] },
      };
    },
  });
}
