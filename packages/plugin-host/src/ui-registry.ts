import { z } from "zod";
import { PLUGIN_UI_MAX_EXPLICIT_CHARS } from "@anypal/contracts";
import type {
  PluginUiContribution,
  PluginUiDescriptor,
  PluginUiRequest,
  PluginUiView,
  ToolContext,
} from "@anypal/contracts";
import { cancellable } from "./lifecycle";

const text = z.string().max(4000);
const node: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z
      .object({
        type: z.literal("choice-list"),
        title: text,
        backAction: text,
        searchPlaceholder: text,
        action: text,
        selectedValue: text,
        groups: z
          .array(
            z
              .object({
                label: text.optional(),
                options: z
                  .array(
                    z
                      .object({
                        label: text,
                        value: text,
                        icon: z.literal("branch").optional(),
                      })
                      .strict(),
                  )
                  .max(500),
              })
              .strict(),
          )
          .max(20),
      })
      .strict(),
    z
      .object({
        type: z.literal("configuration-link"),
        label: text,
        value: text.optional(),
        action: text,
        icon: z.enum(["branch", "environment"]).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("toggle"),
        label: text,
        checked: z.boolean(),
        action: text,
        disabled: z.boolean().optional(),
        description: text.optional(),
        icon: z.literal("worktree").optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("conversation-link"),
        label: text,
        sessionId: z.string().min(1).max(200),
        messageId: z.string().min(1).max(200).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("skill-import"),
        label: text,
        path: z.string().min(1).max(4000),
      })
      .strict(),
    z
      .object({
        type: z.literal("status"),
        label: text,
        state: z.enum(["pending", "running", "done"]),
        detail: text.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("link"),
        label: text,
        url: text.refine((value) => {
          try {
            const url = new URL(value);
            return (
              ["https:", "http:"].includes(url.protocol) &&
              !url.username &&
              !url.password
            );
          } catch {
            return false;
          }
        }),
        description: text.optional(),
        icon: z
          .string()
          .max(20_000)
          .regex(/^data:image\/(?:png|jpeg|webp|x-icon);base64,/)
          .optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("result-list"),
        query: text.optional(),
        queryLabel: text.optional(),
        limitLabel: text.optional(),
        countLabel: text.optional(),
        items: z
          .array(
            z
              .object({
                title: text,
                url: text.refine((value) => {
                  try {
                    const url = new URL(value);
                    return (
                      ["https:", "http:"].includes(url.protocol) &&
                      !url.username &&
                      !url.password
                    );
                  } catch {
                    return false;
                  }
                }),
                description: text.optional(),
                icon: z
                  .string()
                  .max(20_000)
                  .regex(/^data:image\/(?:png|jpeg|webp|x-icon);base64,/)
                  .optional(),
              })
              .strict(),
          )
          .max(20),
      })
      .strict(),
    z
      .object({
        type: z.literal("choice-form"),
        selected: z.array(z.number().int().min(0).max(7)).max(8).optional(),
        readOnly: z.boolean().optional(),
        responseText: z.string().max(1000).optional(),
        action: text,
        options: z.array(z.string().min(1).max(200)).max(8),
        multiple: z.boolean(),
        label: text,
        placeholder: text,
        maxLength: z.number().int().min(1).max(1000),
      })
      .strict(),
    z
      .object({
        type: z.literal("console"),
        cwd: text,
        command: text,
        description: text.optional(),
        output: z.string().max(16000),
        status: text.optional(),
      })
      .strict(),
    z.object({ type: z.literal("code"), text: z.string().max(16000) }).strict(),
    z
      .object({
        type: z.literal("table"),
        caption: z.string().max(200).optional(),
        columns: z.array(z.string().max(200)).min(1).max(20),
        rows: z.array(z.array(z.string().max(2000)).max(20)).max(50),
      })
      .strict()
      .refine(
        (table) =>
          table.rows.every((row) => row.length === table.columns.length),
        "Table rows must match columns",
      ),
    z
      .object({
        type: z.literal("document"),
        text: z.string().max(32000),
        previewText: z.string().max(4000).optional(),
        label: text.optional(),
        meta: text.optional(),
        expandLabel: text.optional(),
        collapseLabel: text.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("progress"),
        label: text,
        description: text.optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("diff"),
        before: z.string().max(16000),
        after: z.string().max(16000),
        startLine: z.number().int().min(1).optional(),
        truncated: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("text"),
        text,
        tone: z.enum(["muted", "success"]).optional(),
      })
      .strict(),
    z
      .object({
        type: z.enum(["stack", "row"]),
        children: z.array(node).max(1000),
      })
      .strict(),
    z
      .object({
        type: z.literal("button"),
        label: text,
        action: text,
        value: text.optional(),
        icon: z.enum(["circle", "progress", "check", "trash"]).optional(),
        quiet: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("form"),
        initialValue: z.string().max(32000).optional(),
        context: z.string().max(2000).optional(),
        label: text,
        placeholder: text,
        action: text,
        maxLength: z.number().int().min(1).max(32000),
        multiline: z.boolean().optional(),
        submitIcon: z.enum(["plus", "send"]).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("select"),
        label: text,
        action: text,
        context: z.string().max(2000).optional(),
        value: z.string().max(500),
        options: z
          .array(
            z
              .object({
                label: z.string().min(1).max(200),
                value: z.string().max(500),
              })
              .strict(),
          )
          .min(1)
          .max(500),
      })
      .strict()
      .refine(
        (item) =>
          item.options.some((option) => option.value === item.value) &&
          new Set(item.options.map((option) => option.value)).size ===
            item.options.length,
        "Selected option must be declared and unique",
      ),
    z
      .object({ type: z.literal("open-slot"), label: text, target: text })
      .strict(),
  ]),
);
const viewSchema = z
  .object({
    header: z.boolean().optional(),
    hidden: z.boolean().optional(),
    data: z.unknown().optional(),
    conversationView: z
      .object({
        hasContent: z.boolean(),
        workspaceKey: z.string().min(1).max(200).optional(),
        composerDrafts: z
          .array(
            z
              .object({
                id: z.string().uuid(),
                revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                reference: z
                  .object({
                    providerId: z.string().min(1).max(200),
                    resourceId: z.string().min(1).max(2000),
                    title: z.string().min(1).max(200),
                    revision: z.string().max(200).optional(),
                  })
                  .strict(),
                consumedReferences: z
                  .array(
                    z
                      .object({
                        providerId: z.string().min(1).max(200),
                        resourceId: z.string().min(1).max(2000),
                        revision: z.string().min(1).max(200),
                      })
                      .strict(),
                  )
                  .max(16)
                  .refine(
                    (items) =>
                      new Set(
                        items.map((item) =>
                          JSON.stringify([item.providerId, item.resourceId]),
                        ),
                      ).size === items.length,
                    "Duplicate consumed reference",
                  )
                  .optional(),
              })
              .strict(),
          )
          .max(100)
          .refine(
            (items) =>
              new Set(items.map((item) => item.id)).size === items.length,
            "Duplicate composer draft identity",
          )
          .optional(),
        followupContexts: z
          .array(
            z
              .object({
                sessionId: z.string().min(1).max(200),
                messageId: z.string().min(1).max(200),
                reference: z
                  .object({
                    providerId: z.string().min(1).max(200),
                    resourceId: z.string().min(1).max(2000),
                    title: z.string().min(1).max(200),
                    revision: z.string().max(200).optional(),
                  })
                  .strict(),
              })
              .strict(),
          )
          .max(1000)
          .optional(),
      })
      .strict()
      .optional(),
    audioInput: z
      .object({
        realtime: z.boolean().optional(),
        optimize: z.boolean().optional(),
        ready: z.boolean(),
        preparing: z.boolean().optional(),
        error: z.string().max(4000).optional(),
        progress: z
          .object({
            label: z.string().min(1).max(200),
            completed: z.number().finite().nonnegative().optional(),
            total: z.number().finite().positive().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    live: z.boolean().optional(),
    scroll: z.boolean().optional(),
    width: z.enum(["normal", "wide"]).optional(),
    surface: z
      .object({
        html: z.string().max(262144),
        width: z.number().int().min(24).max(800).optional(),
        height: z.number().int().min(24).max(600).optional(),
      })
      .strict()
      .optional(),
    title: text,
    badge: z.string().max(120).optional(),
    children: z.array(node).max(1000),
  })
  .strict();

export class UiRegistry {
  private calls = new Set<{
    owner: string;
    context: ToolContext;
    controller: AbortController;
  }>();
  private entries = new Map<
    string,
    { owner: string; contribution: PluginUiContribution; signal: AbortSignal }
  >();
  constructor(
    private available: (owner: string, project?: string) => boolean,
    private readonly executeCommand?: (
      owner: string,
      id: string,
      input: unknown,
      context: ToolContext,
      request: PluginUiRequest,
      authority?: import("./command-dispatcher").CommandAuthority,
    ) => Promise<unknown>,
    private readonly commandReadOnly?: (owner: string, id: string) => boolean,
  ) {}
  register(
    owner: string,
    input: PluginUiContribution,
    signal: AbortSignal,
  ): () => void {
    const contribution = {
      ...input,
      requiredPermissions: Object.freeze([...input.requiredPermissions]),
      ...(input.commands
        ? { commands: Object.freeze([...input.commands]) }
        : {}),
    };
    if (
      contribution.slot === "pal.conversation.header" &&
      (!contribution.hostRenderer || contribution.frontend)
    )
      throw new Error("Header entries must own their UI; use hostRenderer");
    if (contribution.slot === "pal.ui.workbench" && contribution.frontend)
      throw new Error(
        "Workbenches must render in the host; use hostRenderer instead of frontend",
      );
    if (
      contribution.beforeComposerLayout !== undefined &&
      (contribution.beforeComposerLayout !== "floating" ||
        contribution.slot !== "pal.conversation.before-composer")
    )
      throw new Error("Floating layout requires a before-composer UI slot");
    if (contribution.composerMode !== undefined) {
      if (
        contribution.slot !== "pal.conversation.before-composer" ||
        !contribution.actions?.includes(contribution.composerMode.action)
      )
        throw new Error("Composer mode requires a before-composer UI action");
      const { locales, ...metadata } = z
        .object({
          title: z.string().min(1).max(80),
          description: z.string().max(240).optional(),
          locales: z
            .record(
              z
                .object({
                  name: z.string().max(80).optional(),
                  title: z.string().min(1).max(80).optional(),
                  description: z.string().max(240).optional(),
                })
                .strict(),
            )
            .optional(),
          alias: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
          action: z.string().min(1).max(120),
        })
        .strict()
        .parse(contribution.composerMode);
      contribution.composerMode = {
        ...metadata,
        ...(locales
          ? {
              locales: Object.fromEntries(
                Object.entries(locales).map(([locale, messages]) => [
                  locale,
                  {
                    ...(messages.name !== undefined
                      ? { name: messages.name }
                      : {}),
                    ...(messages.title !== undefined
                      ? { title: messages.title }
                      : {}),
                    ...(messages.description !== undefined
                      ? { description: messages.description }
                      : {}),
                  },
                ]),
              ),
            }
          : {}),
      };
    }
    if (
      contribution.messagePresentation !== undefined &&
      (typeof contribution.messagePresentation !== "boolean" ||
        contribution.slot !== "pal.ui.panel" ||
        !contribution.hostRenderer ||
        contribution.nativeCapabilities?.some(
          (capability) => capability !== "web-preview",
        ))
    )
      throw new Error("Message presentation requires a trusted panel renderer");
    if (
      contribution.contentDirective !== undefined &&
      (!/^[a-z][a-z0-9-]{0,50}$/.test(contribution.contentDirective) ||
        !contribution.messagePresentation ||
        [...this.entries.values()].some(
          (entry) =>
            entry.contribution.contentDirective ===
            contribution.contentDirective,
        ))
    )
      throw new Error("Content directives require a unique message panel tag");
    if (
      contribution.sandboxDocuments !== undefined &&
      (contribution.sandboxDocuments !== true ||
        !contribution.hostRenderer ||
        contribution.slot !== "pal.ui.panel" ||
        !contribution.requiredPermissions.includes("pal.browser.control"))
    )
      throw new Error(
        "Sandbox documents require a trusted panel and browser.control",
      );
    if (contribution.restoreVersion !== undefined) {
      contribution.restoreVersion = z
        .number()
        .int()
        .min(1)
        .max(1000)
        .parse(contribution.restoreVersion);
    }
    if (
      contribution.commandInvalidation !== undefined &&
      contribution.commandInvalidation !== "manual"
    )
      throw new Error("Invalid command invalidation policy");
    if (contribution.commandLimits !== undefined) {
      contribution.commandLimits = Object.freeze(
        z
          .object({
            maxInputChars: z
              .number()
              .int()
              .min(1)
              .max(PLUGIN_UI_MAX_EXPLICIT_CHARS)
              .optional(),
            maxResultChars: z
              .number()
              .int()
              .min(1)
              .max(PLUGIN_UI_MAX_EXPLICIT_CHARS)
              .optional(),
            maxResultValues: z.number().int().min(1).max(1_000_000).optional(),
            timeoutMs: z.number().int().min(1000).max(150000).optional(),
          })
          .strict()
          .parse(contribution.commandLimits),
      );
    }
    if (contribution.viewLimits !== undefined) {
      if (
        !(contribution.frontend && contribution.slot === "pal.ui.panel") &&
        !(
          contribution.hostRenderer &&
          [
            "pal.tool.result",
            "pal.conversation.before-composer",
            "pal.conversation.header",
            "pal.ui.panel",
            "pal.ui.workbench",
          ].includes(contribution.slot)
        )
      )
        throw new Error(
          "Extended view limits require a frontend panel or a host renderer",
        );
      const limits = z
        .object({
          maxChars: z
            .number()
            .int()
            .min(5000000)
            .max(PLUGIN_UI_MAX_EXPLICIT_CHARS),
          maxValues: z.number().int().min(30000).max(120000),
        })
        .strict()
        .parse(contribution.viewLimits);
      contribution.viewLimits = Object.freeze({ ...limits });
    }
    if (contribution.readOnlyActions !== undefined) {
      const actions = z
        .array(z.string().min(1).max(120))
        .max(200)
        .parse(contribution.readOnlyActions);
      if (actions.some((action) => !contribution.actions?.includes(action)))
        throw new Error("Read-only UI actions must be declared actions");
      contribution.readOnlyActions = Object.freeze([...actions]);
    }
    if (contribution.actionLimits !== undefined) {
      if (
        contribution.slot !== "pal.ui.panel" &&
        !(
          contribution.hostRenderer &&
          [
            "pal.tool.result",
            "pal.conversation.before-composer",
            "pal.conversation.header",
            "pal.ui.panel",
            "pal.ui.workbench",
          ].includes(contribution.slot)
        )
      )
        throw new Error(
          "Extended action limits require a panel or a host renderer",
        );
      const limits = z
        .object({
          maxValueChars: z
            .number()
            .int()
            .min(4000)
            .max(PLUGIN_UI_MAX_EXPLICIT_CHARS),
          timeoutMs: z.number().int().min(1000).max(60000).optional(),
        })
        .strict()
        .parse(contribution.actionLimits);
      contribution.actionLimits = Object.freeze({
        maxValueChars: limits.maxValueChars,
        ...(limits.timeoutMs !== undefined
          ? { timeoutMs: limits.timeoutMs }
          : {}),
      });
    }
    if (
      contribution.bindTerminal &&
      (typeof contribution.bindTerminal !== "function" ||
        contribution.slot !== "pal.ui.panel" ||
        !contribution.nativeCapabilities?.includes("terminal"))
    )
      throw new Error("Terminal binding requires a native terminal panel");
    if (
      !contribution.id.startsWith(owner + ".") ||
      this.entries.has(contribution.id)
    )
      throw new Error("Invalid or duplicate UI contribution ID");
    if (
      ![
        "pal.conversation.before-composer",
        "pal.conversation.header",
        "pal.conversation.composer",
        "pal.conversation.composer.dock",
        "pal.sidebar.footer.action",
        "pal.settings.general.item",
        "pal.settings.theme.item",
        "pal.conversation.welcome.hero",
        "pal.conversation.welcome.context",
        "pal.conversation.welcome.body",
        "pal.composer.environment",
        "pal.conversation.stage",
        "pal.window.overlay",
        "pal.tool.result",
        "pal.tool.approval",
        "pal.ui.panel",
        "pal.ui.workbench",
      ].includes(contribution.slot) ||
      typeof contribution.render !== "function"
    )
      throw new Error("Invalid UI contribution");
    if (
      contribution.scope !== undefined &&
      (!["project", "conversation"].includes(contribution.scope) ||
        !["pal.ui.panel", "pal.conversation.before-composer"].includes(
          contribution.slot,
        ))
    )
      throw new Error(
        "Project scope requires a panel or before-composer contribution",
      );
    if (contribution.slot === "pal.ui.workbench") {
      z.object({
        title: z.string().min(1).max(200),
        icon: z
          .enum([
            "box",
            "calendar",
            "clock",
            "files",
            "network",
            "waypoints",
            "kanban",
          ])
          .optional(),
        order: z.number().int().min(-1000).max(1000).optional(),
        locales: z
          .record(z.object({ title: z.string().max(200).optional() }).strict())
          .optional(),
      })
        .strict()
        .parse(contribution.workbench);
    } else if (contribution.workbench)
      throw new Error("Workbench metadata requires workbench slot");
    if (contribution.conversationView) {
      if (
        contribution.slot !== "pal.ui.workbench" ||
        !contribution.hostRenderer
      )
        throw new Error("Conversation view requires a host-rendered workbench");
      if (!contribution.requiredPermissions.includes("pal.history.read"))
        throw new Error("Conversation view requires pal.history.read");
      const metadata = z
        .object({
          title: z.string().min(1).max(200),
          placement: z.enum(["conversation", "workbench"]).optional(),
          canvasOnly: z.boolean().optional(),
          materials: z.boolean().optional(),
          nativeRequests: z.boolean().optional(),
          nativeComposer: z.boolean().optional(),
          draftCommitAction: z.string().min(1).max(120).optional(),
          draftStageAction: z.string().min(1).max(120).optional(),
          followupStageAction: z.string().min(1).max(120).optional(),
          draftReferencesAction: z.string().min(1).max(120).optional(),
          roleTasks: z.boolean().optional(),
          materialDropAction: z.string().min(1).max(120).optional(),
          sessionMountAction: z.string().min(1).max(120).optional(),
          locales: z
            .record(
              z.object({ title: z.string().max(200).optional() }).strict(),
            )
            .optional(),
        })
        .strict()
        .parse(contribution.conversationView);
      if (
        metadata.nativeRequests &&
        (metadata.placement !== "workbench" ||
          !contribution.requiredPermissions.includes("pal.models.generate"))
      )
        throw new Error(
          "Native requests require a conversation workbench and models.generate",
        );
      if (
        metadata.nativeComposer &&
        (!metadata.nativeRequests || metadata.placement !== "workbench")
      )
        throw new Error(
          "Native composer requires an authorized native-request workbench",
        );
      if (
        metadata.draftCommitAction &&
        (!metadata.nativeComposer ||
          !contribution.actions?.includes(metadata.draftCommitAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("pal.storage.write"))
      )
        throw new Error(
          "Draft commit requires a declared native-composer storage action",
        );
      if (
        metadata.draftStageAction &&
        (!metadata.nativeComposer ||
          !contribution.actions?.includes(metadata.draftStageAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("pal.storage.write"))
      )
        throw new Error(
          "Draft staging requires a declared native-composer storage action",
        );
      if (
        metadata.draftReferencesAction &&
        (!metadata.nativeComposer ||
          !contribution.actions?.includes(metadata.draftReferencesAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("pal.storage.write"))
      )
        throw new Error(
          "Draft references require a declared native-composer storage action",
        );
      if (
        metadata.followupStageAction &&
        (!metadata.nativeComposer ||
          !metadata.draftReferencesAction ||
          !contribution.actions?.includes(metadata.followupStageAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("pal.storage.write"))
      )
        throw new Error(
          "Follow-up staging requires a declared native-composer reference storage action",
        );
      if (
        metadata.materials &&
        (metadata.placement !== "workbench" ||
          !contribution.requiredPermissions.includes("pal.storage.write"))
      )
        throw new Error(
          "Independent materials require a conversation workbench and storage.write",
        );
      if (
        metadata.materialDropAction &&
        (!metadata.materials ||
          !contribution.actions?.includes(metadata.materialDropAction) ||
          !contribution.act)
      )
        throw new Error("Material drop requires a declared materials action");
      if (
        metadata.sessionMountAction &&
        (metadata.placement !== "workbench" ||
          !contribution.requiredPermissions.includes("pal.storage.write") ||
          !contribution.actions?.includes(metadata.sessionMountAction) ||
          !contribution.act)
      )
        throw new Error(
          "Session mounting requires a declared workbench storage action",
        );
      contribution.conversationView = Object.freeze({
        title: metadata.title,
        ...(metadata.placement ? { placement: metadata.placement } : {}),
        ...(metadata.canvasOnly !== undefined
          ? { canvasOnly: metadata.canvasOnly }
          : {}),
        ...(metadata.materials !== undefined
          ? { materials: metadata.materials }
          : {}),
        ...(metadata.nativeRequests !== undefined
          ? { nativeRequests: metadata.nativeRequests }
          : {}),
        ...(metadata.nativeComposer !== undefined
          ? { nativeComposer: metadata.nativeComposer }
          : {}),
        ...(metadata.draftCommitAction
          ? { draftCommitAction: metadata.draftCommitAction }
          : {}),
        ...(metadata.draftStageAction
          ? { draftStageAction: metadata.draftStageAction }
          : {}),
        ...(metadata.followupStageAction
          ? { followupStageAction: metadata.followupStageAction }
          : {}),
        ...(metadata.draftReferencesAction
          ? { draftReferencesAction: metadata.draftReferencesAction }
          : {}),
        ...(metadata.roleTasks !== undefined
          ? { roleTasks: metadata.roleTasks }
          : {}),
        ...(metadata.materialDropAction
          ? { materialDropAction: metadata.materialDropAction }
          : {}),
        ...(metadata.sessionMountAction
          ? { sessionMountAction: metadata.sessionMountAction }
          : {}),
        ...(metadata.locales
          ? {
              locales: Object.fromEntries(
                Object.entries(metadata.locales).map(([locale, value]) => [
                  locale,
                  value.title !== undefined ? { title: value.title } : {},
                ]),
              ),
            }
          : {}),
      });
    }
    if (contribution.roleTasks || contribution.conversationView?.roleTasks) {
      if (
        !contribution.conversationView?.roleTasks ||
        contribution.conversationView.placement !== "workbench" ||
        !contribution.hostRenderer ||
        contribution.slot !== "pal.ui.workbench" ||
        !contribution.roleTasks ||
        typeof contribution.roleTasks.catalog !== "function" ||
        typeof contribution.roleTasks.start !== "function" ||
        ![
          "pal.runs.schedule",
          "pal.runs.delegate",
          "pal.storage.read",
          "pal.storage.write",
        ].every((permission) =>
          contribution.requiredPermissions.includes(
            permission as import("@anypal/contracts").PluginPermission,
          ),
        )
      )
        throw new Error(
          "Role tasks require an explicitly authorized native workbench",
        );
      contribution.roleTasks = Object.freeze({ ...contribution.roleTasks });
    }
    if (
      contribution.stageId &&
      (contribution.slot !== "pal.ui.panel" ||
        !contribution.stageId.startsWith(`${owner}.`) ||
        contribution.stageId.length > 200)
    )
      throw new Error("Stage panel must reference its own plugin stage");
    if (contribution.stage) {
      if (contribution.slot !== "pal.conversation.stage")
        throw new Error("Stage metadata requires conversation.stage slot");
      if (!contribution.frontend)
        throw new Error("Conversation stage requires a plugin frontend");
      z.object({
        title: z.string().min(1).max(200),
        embedded: z.boolean().optional(),
        image: z
          .string()
          .max(65536)
          .regex(/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/)
          .optional(),
        composerLayout: z
          .object({
            width: z.number().min(320).max(1000),
            compactBottom: z.number().min(0).max(240),
          })
          .strict()
          .optional(),
        composerTheme: z
          .object({
            light: z.record(
              z.enum(["surface", "text", "muted", "border", "accent"]),
              z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
            ),
            dark: z.record(
              z.enum(["surface", "text", "muted", "border", "accent"]),
              z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
            ),
          })
          .strict()
          .optional(),
        locales: z
          .record(z.object({ title: z.string().max(200).optional() }))
          .optional(),
      })
        .strict()
        .parse(contribution.stage);
    } else if (contribution.slot === "pal.conversation.stage")
      throw new Error("Conversation stage requires stage metadata");
    if (
      contribution.accepts &&
      (contribution.slot !== "pal.ui.panel" ||
        !["web", "file"].includes(contribution.accepts))
    )
      throw new Error("Invalid panel capability");
    if (contribution.audioInput) {
      z.object({
        contributionId: z.string().min(1).max(200),
        prepareCommand: z.string().min(1).max(120).optional(),
      })
        .strict()
        .parse(contribution.audioInput);
      if (
        contribution.audioInput.prepareCommand &&
        !contribution.commands?.includes(contribution.audioInput.prepareCommand)
      )
        throw new Error("Audio preparation command must be declared");
      if (
        contribution.slot !== "pal.conversation.composer" ||
        !contribution.audioInput.contributionId.startsWith(owner + ".") ||
        !contribution.requiredPermissions.includes("pal.audio.record")
      )
        throw new Error("Invalid audio input capability");
    }
    if (
      contribution.nativeCapabilities &&
      (!Array.isArray(contribution.nativeCapabilities) ||
        contribution.nativeCapabilities.length > 1 ||
        contribution.nativeCapabilities.some(
          (value) => !["web-preview", "terminal"].includes(value),
        ) ||
        contribution.slot !== "pal.ui.panel" ||
        (!contribution.frontend &&
          !(
            contribution.hostRenderer &&
            contribution.nativeCapabilities.every(
              (value) => value === "terminal" || value === "web-preview",
            )
          )) ||
        contribution.nativeCapabilities.some(
          (value) =>
            !contribution.requiredPermissions.includes(
              value === "terminal" ? "pal.process.spawn" : "pal.network.fetch",
            ),
        ))
    )
      throw new Error("Invalid native UI capability");
    if (
      contribution.persistentSession &&
      (!contribution.requiredPermissions.includes("pal.browser.control") ||
        contribution.slot !== "pal.ui.panel")
    )
      throw new Error("Persistent session requires browser control permission");
    if (contribution.launcher) {
      if (contribution.slot !== "pal.ui.panel")
        throw new Error("Launcher requires panel slot");
      z.object({
        multiple: z.boolean().optional(),
        image: z
          .string()
          .max(65536)
          .regex(/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/)
          .optional(),
        title: z.string().min(1).max(200),
        description: z.string().max(500).optional(),
        locales: z
          .record(
            z.object({
              title: z.string().max(200).optional(),
              description: z.string().max(500).optional(),
            }),
          )
          .optional(),
        icon: z
          .enum(["globe", "terminal", "file", "box", "folder", "git-diff"])
          .optional(),
        contentIcon: z.literal("file").optional(),
        defaultRegion: z.enum(["right", "bottom"]).optional(),
        defaultOrder: z.number().int().min(-1000).max(1000).optional(),
      })
        .strict()
        .parse(contribution.launcher);
    }
    const entry = { owner, contribution, signal };
    this.entries.set(contribution.id, entry);
    return () => {
      if (this.entries.get(contribution.id) === entry)
        this.entries.delete(contribution.id);
    };
  }
  list(projectId: string): PluginUiDescriptor[] {
    return [...this.entries.values()]
      .filter((entry) => this.available(entry.owner, projectId))
      .map(
        ({
          owner,
          contribution: {
            id,
            slot,
            beforeComposerLayout,
            composerMode,
            scope,
            toolNames,
            icon,
            accepts,
            frontend,
            hostRenderer,
            messagePresentation,
            contentDirective,
            sandboxDocuments,
            restoreVersion,
            nativeCapabilities,
            audioInput,
            launcher,
            persistentSession,
            stage,
            stageId,
            workbench,
            conversationView,
            actionLimits,
            commandLimits,
            commands,
            commandInvalidation,
            capabilities,
            requiredPermissions,
            viewLimits,
          },
        }) => ({
          owner,
          ...(commands ? { commands: [...commands] } : {}),
          requiredPermissions: [...requiredPermissions],
          ...(capabilities
            ? { capabilities: capabilities.map((ref) => ({ ...ref })) }
            : {}),
          ...(slot === "pal.ui.panel" ||
          slot === "pal.conversation.before-composer"
            ? {
                scope: scope ?? ("conversation" as const),
              }
            : {}),
          ...(commandLimits ? { commandLimits: { ...commandLimits } } : {}),
          ...(commandInvalidation ? { commandInvalidation } : {}),
          ...(actionLimits ? { actionLimits: { ...actionLimits } } : {}),
          ...(viewLimits ? { viewLimits: { ...viewLimits } } : {}),
          ...(workbench ? { workbench } : {}),
          ...(conversationView
            ? { conversationView: structuredClone(conversationView) }
            : {}),
          ...(launcher ? { launcher } : {}),
          ...(persistentSession ? { persistentSession } : {}),
          ...(stage ? { stage } : {}),
          ...(stageId ? { stageId } : {}),
          id,
          slot,
          ...(beforeComposerLayout ? { beforeComposerLayout } : {}),
          ...(composerMode
            ? { composerMode: structuredClone(composerMode) }
            : {}),
          ...(frontend ? { frontend } : {}),
          ...(hostRenderer ? { hostRenderer } : {}),
          ...(messagePresentation ? { messagePresentation } : {}),
          ...(contentDirective ? { contentDirective } : {}),
          ...(sandboxDocuments ? { sandboxDocuments } : {}),
          ...(restoreVersion ? { restoreVersion } : {}),
          ...(nativeCapabilities ? { nativeCapabilities } : {}),
          ...(audioInput ? { audioInput } : {}),
          ...(accepts ? { accepts } : {}),
          ...(toolNames ? { toolNames } : {}),
          ...(icon ? { icon } : {}),
        }),
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  reconcile(): void {
    for (const call of this.calls)
      if (!this.available(call.owner, call.context.projectId))
        call.controller.abort(new Error("UI contribution disabled"));
  }
  bindTerminal(
    request: PluginUiRequest,
    context: ToolContext,
  ): import("@anypal/contracts").PluginTerminalPort {
    const entry = this.entries.get(request.id);
    const check = () => {
      context.signal.throwIfAborted();
      entry?.signal.throwIfAborted();
      if (
        !entry ||
        request.sessionId !== context.sessionId ||
        this.entries.get(request.id) !== entry ||
        !this.available(entry.owner, context.projectId) ||
        !entry.contribution.nativeCapabilities?.includes("terminal") ||
        !entry.contribution.bindTerminal
      )
        throw new Error("Terminal binding unavailable");
    };
    check();
    const port = entry!.contribution.bindTerminal!(request, {
      ...context,
      signal: AbortSignal.any([context.signal, entry!.signal]),
    });
    return {
      close: () => port.close?.(),
      snapshot: () => {
        check();
        return port.snapshot();
      },
      write: (data) => {
        check();
        port.write(data);
      },
      resize: (cols, rows) => {
        check();
        port.resize(cols, rows);
      },
      subscribe: (output, exit) => {
        check();
        const valid = () =>
          this.entries.get(request.id) === entry &&
          !entry!.signal.aborted &&
          !context.signal.aborted &&
          this.available(entry!.owner, context.projectId);
        const unsubscribe = port.subscribe(
          (event) => {
            if (valid()) output(event);
          },
          (event) => {
            if (valid()) exit(event);
          },
        );
        const signal = AbortSignal.any([context.signal, entry!.signal]);
        signal.addEventListener("abort", unsubscribe, { once: true });
        return () => {
          signal.removeEventListener("abort", unsubscribe);
          unsubscribe();
        };
      },
    };
  }
  private async withRoleTasks<T>(
    request: PluginUiRequest,
    context: ToolContext,
    operation: (
      hooks: NonNullable<PluginUiContribution["roleTasks"]>,
      current: ToolContext,
      check: () => void,
    ) => Promise<T>,
  ): Promise<T> {
    const entry = this.entries.get(request.id);
    const check = () => {
      context.signal.throwIfAborted();
      if (
        !entry ||
        this.entries.get(request.id) !== entry ||
        entry.signal.aborted ||
        !this.available(entry.owner, context.projectId) ||
        !entry.contribution.conversationView?.roleTasks ||
        !entry.contribution.roleTasks
      )
        throw new Error("Role task contribution unavailable");
      if (
        !context.projectId ||
        request.projectId !== context.projectId ||
        request.sessionId ||
        context.sessionId ||
        request.action ||
        request.tool
      )
        throw new Error(
          "Role tasks require a project-scoped fresh conversation request",
        );
    };
    check();
    const controller = new AbortController();
    const call = { owner: entry!.owner, context, controller };
    this.calls.add(call);
    const signal = AbortSignal.any([
      context.signal,
      entry!.signal,
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    const current = { ...context, signal };
    const active = () => {
      signal.throwIfAborted();
      check();
    };
    try {
      const result = await cancellable(
        operation(entry!.contribution.roleTasks!, current, active),
        signal,
      );
      active();
      return result;
    } finally {
      this.calls.delete(call);
    }
  }
  async roleTaskCatalog(
    request: PluginUiRequest,
    context: ToolContext,
  ): Promise<readonly { id: string; name: string; description: string }[]> {
    return this.withRoleTasks(
      request,
      context,
      async (hooks, current, check) => {
        const catalog = z
          .array(
            z
              .object({
                id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
                name: z.string().trim().min(1).max(120),
                description: z.string().max(2000),
              })
              .strict(),
          )
          .max(100)
          .parse(await hooks.catalog(structuredClone(request), current));
        check();
        if (new Set(catalog.map((role) => role.id)).size !== catalog.length)
          throw new Error("Duplicate role identity");
        return catalog;
      },
    );
  }
  async startRoleTask(
    request: PluginUiRequest,
    input: Parameters<
      NonNullable<PluginUiContribution["roleTasks"]>["start"]
    >[0],
    context: ToolContext,
  ): Promise<import("@anypal/contracts").NativeConversationReceipt> {
    const selected = z
      .object({
        workspaceKey: z.string().min(1).max(200),
        roleId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
        content: z.string().trim().min(1).max(100000),
        contextMode: z.literal("compiled").optional(),
        contextInput: z
          .string()
          .min(1)
          .max(100000)
          .refine((value) => !!value.trim())
          .optional(),
        attachmentIds: z
          .array(z.string().uuid())
          .max(8)
          .refine((ids) => new Set(ids).size === ids.length)
          .optional(),
        selection: z
          .object({
            profileId: z.string().min(1).max(200),
            model: z.string().min(1).max(400),
            reasoningEffort: z.enum([
              "none",
              "minimal",
              "low",
              "medium",
              "high",
              "xhigh",
              "max",
              "default",
            ]),
            cliReasoning: z.string().max(200).optional(),
          })
          .strict(),
      })
      .strict()
      .refine(
        (value) =>
          (value.contextMode === "compiled") ===
          (value.contextInput !== undefined),
        "Compiled original input required",
      )
      .parse(input);
    return this.withRoleTasks(
      request,
      context,
      async (hooks, current, check) => {
        const view = await this.request(structuredClone(request), current);
        check();
        if (view.conversationView?.workspaceKey !== selected.workspaceKey)
          throw new Error("Role task canvas changed");
        const catalog = await this.roleTaskCatalog(request, current);
        check();
        if (!catalog.some((role) => role.id === selected.roleId))
          throw new Error("Selected role unavailable");
        const receipt = await hooks.start(
          {
            workspaceKey: selected.workspaceKey,
            roleId: selected.roleId,
            content: selected.content,
            selection: {
              profileId: selected.selection.profileId,
              model: selected.selection.model,
              reasoningEffort: selected.selection.reasoningEffort,
              ...(selected.selection.cliReasoning !== undefined
                ? { cliReasoning: selected.selection.cliReasoning }
                : {}),
            },
            ...(selected.attachmentIds
              ? { attachmentIds: selected.attachmentIds }
              : {}),
            ...(selected.contextMode
              ? {
                  contextMode: selected.contextMode,
                  contextInput: selected.contextInput!,
                }
              : {}),
          },
          structuredClone(request),
          current,
        );
        check();
        return z
          .object({
            sessionId: z.string().min(1).max(200),
            runId: z.string().min(1).max(200),
            messageId: z.string().min(1).max(200),
          })
          .strict()
          .parse(receipt);
      },
    );
  }
  async request(
    request: PluginUiRequest,
    context: ToolContext,
  ): Promise<PluginUiView> {
    const entry = this.entries.get(request.id);
    if (!entry) throw new Error("UI contribution unavailable");
    const controller = new AbortController();
    const call = { owner: entry.owner, context, controller };
    this.calls.add(call);
    try {
      return await this.execute(request, {
        ...context,
        signal: AbortSignal.any([context.signal, controller.signal]),
      });
    } finally {
      this.calls.delete(call);
    }
  }
  async unmount(request: PluginUiRequest, context: ToolContext): Promise<void> {
    const entry = this.entries.get(request.id);
    if (
      !request.mountId ||
      !entry?.contribution.unmount ||
      !this.available(entry.owner, context.projectId)
    )
      return;
    const signal = AbortSignal.any([
      context.signal,
      entry.signal,
      AbortSignal.timeout(5000),
    ]);
    await cancellable(
      Promise.resolve(
        entry.contribution.unmount(structuredClone(request), {
          ...context,
          signal,
        }),
      ),
      signal,
    );
  }
  commandChangesState(ui: string, command: string): boolean {
    const entry = this.entries.get(ui);
    return (
      entry?.contribution.commandInvalidation !== "manual" &&
      !!entry?.contribution.commands?.includes(command) &&
      !this.commandReadOnly?.(entry.owner, command)
    );
  }
  async command(
    request: PluginUiRequest,
    context: ToolContext,
    id: string,
    input: unknown,
  ): Promise<unknown> {
    const entry = this.entries.get(request.id);
    if (
      !entry ||
      !this.available(entry.owner, context.projectId) ||
      !entry.contribution.commands?.includes(id) ||
      !this.executeCommand ||
      (request.presentation && !entry.contribution.messagePresentation) ||
      (request.tool &&
        !entry.contribution.toolNames?.includes(request.tool.name))
    )
      throw new Error("UI command unavailable");
    const limits = entry.contribution.commandLimits;
    const encoded = JSON.stringify(input);
    if (
      encoded === undefined ||
      encoded.length > (limits?.maxInputChars ?? 4000)
    )
      throw new Error("Command input exceeds declared limit");
    if (
      [...this.calls].filter((call) => call.owner === entry.owner).length >= 32
    )
      throw new Error("Plugin task limit reached");
    const controller = new AbortController();
    const signal = AbortSignal.any([
      context.signal,
      controller.signal,
      entry.signal,
      AbortSignal.timeout(limits?.timeoutMs ?? 150000),
    ]);
    const current = { ...context, signal };
    const call = { owner: entry.owner, context: current, controller };
    this.calls.add(call);
    try {
      const acceptResult = (result: unknown): void => {
        signal.throwIfAborted();
        if (
          this.entries.get(request.id) !== entry ||
          !this.available(entry.owner, context.projectId)
        )
          throw new Error("UI contribution disabled");
        let count = 0;
        const inspect = (value: unknown, depth: number): void => {
          if (++count > (limits?.maxResultValues ?? 30000) || depth > 16)
            throw new Error("Command result too complex");
          if (value && typeof value === "object")
            for (const child of Object.values(value)) inspect(child, depth + 1);
        };
        inspect(result, 0);
        if (
          JSON.stringify(result ?? null).length >
          (limits?.maxResultChars ?? 5_000_000)
        )
          throw new Error("Command result too large");
      };
      return await cancellable(
        this.executeCommand(
          entry.owner,
          id,
          structuredClone(input),
          current,
          request,
          {
            permissionBudget: entry.contribution.requiredPermissions,
            acceptResult,
          },
        ),
        signal,
      );
    } finally {
      this.calls.delete(call);
    }
  }
  actionChangesState(id: string, action: string): boolean {
    return !this.entries
      .get(id)
      ?.contribution.readOnlyActions?.includes(action);
  }
  private async execute(
    request: PluginUiRequest,
    context: ToolContext,
  ): Promise<PluginUiView> {
    const entry = this.entries.get(request.id);
    if (!entry || !this.available(entry.owner, context.projectId))
      throw new Error("UI contribution unavailable");
    if (request.presentation && !entry.contribution.messagePresentation)
      throw new Error("Message presentation unavailable");
    if (
      request.tool &&
      !entry.contribution.toolNames?.includes(request.tool.name)
    )
      throw new Error("Tool renderer mismatch");
    const signal = AbortSignal.any([
      context.signal,
      entry.signal,
      AbortSignal.timeout(
        request.action
          ? (entry.contribution.actionLimits?.timeoutMs ?? 5000)
          : 5000,
      ),
    ]);
    const current = { ...context, signal };
    if (request.action) {
      if (
        (request.action.value?.length ?? 0) >
        (entry.contribution.actionLimits?.maxValueChars ?? 4000)
      )
        throw new Error("UI action exceeds declared input limit");
      if (
        entry.contribution.slot === "pal.tool.approval" ||
        (entry.contribution.slot === "pal.tool.result" &&
          (!request.toolCallId || !request.tool)) ||
        !entry.contribution.actions?.includes(request.action.id) ||
        !entry.contribution.act
      )
        throw new Error("UI action unavailable");
      await cancellable(
        entry.contribution.act(request.action, current, request),
        signal,
      );
    }
    const view = await cancellable(
      entry.contribution.render(
        request,
        current,
        this.executeCommand
          ? {
              context: current,
              request,
              command: {
                execute: (id, input) =>
                  this.executeCommand!(
                    entry.owner,
                    id,
                    input,
                    current,
                    request,
                  ),
              },
            }
          : undefined,
      ),
      signal,
    );
    if (
      this.entries.get(request.id) !== entry ||
      !this.available(entry.owner, context.projectId)
    )
      throw new Error("UI contribution disabled");
    // Bound depth before recursive schema parsing; also rejects cycles and excessive trees.
    let count = 0;
    const inspect = (value: unknown, depth: number): void => {
      if (
        ++count >
          (entry.contribution.viewLimits?.maxValues ??
            (entry.contribution.frontend || entry.contribution.hostRenderer
              ? 30000
              : 12000)) ||
        depth > 16
      )
        throw new Error("UI view too complex");
      if (value && typeof value === "object")
        for (const child of Object.values(value)) inspect(child, depth + 1);
    };
    inspect(view, 0);
    // File/review frontends fetch one bounded text document, never an entire tree of contents.
    if (
      JSON.stringify(view).length >
      (entry.contribution.viewLimits?.maxChars ??
        (entry.contribution.frontend || entry.contribution.hostRenderer
          ? 5_000_000
          : 300_000))
    )
      throw new Error("UI view too large");
    const parsed = viewSchema.parse(view) as PluginUiView;
    for (const draft of parsed.conversationView?.composerDrafts ?? []) {
      if (
        draft.consumedReferences?.length &&
        (!entry.contribution.conversationView?.draftReferencesAction ||
          draft.consumedReferences.some(
            (reference) => !reference.providerId.startsWith(entry.owner + "."),
          ))
      )
        throw new Error(
          "Consumed draft references outside declared plugin scope",
        );
    }
    if (
      parsed.surface &&
      ![
        "pal.conversation.composer",
        "pal.conversation.composer.dock",
        "pal.sidebar.footer.action",
        "pal.settings.general.item",
        "pal.settings.theme.item",
        "pal.window.overlay",
      ].includes(entry.contribution.slot)
    )
      throw new Error("Document requires an embedded surface slot");
    return parsed;
  }
}
