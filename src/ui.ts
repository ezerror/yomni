import { reviewTranslator, dictionaries } from "./i18n";
import type { PluginRegistration } from "@pal/plugin-sdk";
import type { ReviewCommands } from "./commands/review";
import type { WorkspaceChangeReview } from "./run-changes";
import manifest from "../pal-manifest.json";
export function registerReviewPanel(
  pal: PluginRegistration,
  commands: ReviewCommands,
  changes: WorkspaceChangeReview,
) {
  pal.ui.register({
    id: "pal.git.panel",
    slot: "pal.ui.panel",
    scope: "conversation",
    hostRenderer: "review",
    messagePresentation:
      manifest.declarations.provides.ui[0].messagePresentation,
    restoreVersion: 1,
    commands: [
      ...manifest.declarations.provides.commands.map((command) => command.id),
      "pal.clipboard.write",
      "pal.files.open",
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
      icon: "file",
      locales: Object.fromEntries(
        Object.keys(dictionaries).map((locale) => [
          locale,
          { title: reviewTranslator(locale)("review.title") },
        ]),
      ),
    },
    requiredPermissions: [
      "pal.fs.read",
      "pal.process.spawn",
      "pal.clipboard.write",
    ],
    async render(request, context, execution) {
      if (!execution) throw new Error("Host command execution unavailable");
      const resource = request.resource
        ? (JSON.parse(request.resource) as {
            preview?: boolean;
            runId?: string;
            path?: string;
          })
        : undefined;
      const data =
        request.presentation === "message"
          ? await commands.card(resource ?? {}, execution)
          : resource?.preview === true
            ? await commands.preview(resource, execution)
            : await commands.load({}, execution);
      return {
        title: reviewTranslator(request.locale)("review.title"),
        children: [],
        data: {
          ...data,
          reviewScope: JSON.stringify([
            execution.context.projectId,
            execution.context.sessionId,
          ]),
        },
      };
    },
  });
  pal.ui.register({
    id: "pal.git.indicator",
    slot: "pal.conversation.before-composer",
    beforeComposerLayout: "floating",
    hostRenderer: "indicator",
    actions: ["open"],
    requiredPermissions: ["pal.fs.read"],
    async act(action, context) {
      const review = changes.activeReview(context.sessionId);
      if (
        action.id !== "open" ||
        !review ||
        review.projectId !== context.projectId ||
        review.runId !== action.value ||
        !pal.context.panels
      )
        return;
      await pal.context.panels.open(
        "pal.git.panel",
        JSON.stringify({ runId: review.runId }),
        context,
      );
    },
    async render(_request, context) {
      const review = changes.activeReview(context.sessionId);
      const active =
        review?.projectId === context.projectId ? review : undefined;
      return {
        title: active ? "本轮改动" : "",
        hidden: !active?.files.length,
        children: [],
        data: active
          ? {
              kind: "indicator",
              reviewScope: JSON.stringify([
                context.projectId,
                context.sessionId,
              ]),
              runId: active.runId,
              files: active.files.map(({ path, added, removed }) => ({
                path,
                added,
                removed,
              })),
              added: active.added,
              removed: active.removed,
            }
          : { kind: "indicator", files: [] },
      };
    },
  });
}
