import {
  legacyUiSlotId,
  PANEL_LAUNCHER_ICONS,
  PLUGIN_UI_POSITIONS,
  UI_DESCRIPTOR_KIND,
} from "@yomni/contracts";
import { SlotRegistry } from "./slots/slot-registry";
import { z } from "zod";
import type {
  PluginUiContribution,
  PluginUiDescriptor,
  PluginUiRequest,
  PluginUiView,
  ToolContext,
} from "@yomni/contracts";
import { cancellable } from "./lifecycle";
import { scheduleDeadline } from "./deadline";

const text = z.string();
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
        groups: z.array(
          z
            .object({
              label: text.optional(),
              options: z.array(
                z
                  .object({
                    label: text,
                    value: text,
                    icon: z.literal("branch").optional(),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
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
        sessionId: z.string().min(1),
        messageId: z.string().min(1).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("skill-import"),
        label: text,
        path: z.string().min(1),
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
        items: z.array(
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
                .regex(/^data:image\/(?:png|jpeg|webp|x-icon);base64,/)
                .optional(),
            })
            .strict(),
        ),
      })
      .strict(),
    z
      .object({
        type: z.literal("choice-form"),
        selected: z.array(z.number().int().min(0)).optional(),
        readOnly: z.boolean().optional(),
        responseText: z.string().optional(),
        action: text,
        options: z.array(z.string().min(1)),
        multiple: z.boolean(),
        label: text,
        placeholder: text,
        maxLength: z.number().int().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("console"),
        cwd: text,
        command: text,
        description: text.optional(),
        output: z.string(),
        status: text.optional(),
      })
      .strict(),
    z.object({ type: z.literal("code"), text: z.string() }).strict(),
    z
      .object({
        type: z.literal("table"),
        caption: z.string().optional(),
        columns: z.array(z.string()).min(1),
        rows: z.array(z.array(z.string())),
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
        text: z.string(),
        previewText: z.string().optional(),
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
        before: z.string(),
        after: z.string(),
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
        children: z.array(node),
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
        initialValue: z.string().optional(),
        context: z.string().optional(),
        label: text,
        placeholder: text,
        action: text,
        maxLength: z.number().int().min(1),
        multiline: z.boolean().optional(),
        submitIcon: z.enum(["plus", "send"]).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("select"),
        label: text,
        action: text,
        context: z.string().optional(),
        value: z.string(),
        options: z
          .array(
            z
              .object({
                label: z.string().min(1),
                value: z.string(),
              })
              .strict(),
          )
          .min(1),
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
        workspaceKey: z.string().min(1).optional(),
        composerDrafts: z
          .array(
            z
              .object({
                id: z.string().uuid(),
                revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
                reference: z
                  .object({
                    providerId: z.string().min(1),
                    resourceId: z.string().min(1),
                    title: z.string().min(1),
                    revision: z.string().optional(),
                  })
                  .strict(),
                consumedReferences: z
                  .array(
                    z
                      .object({
                        providerId: z.string().min(1),
                        resourceId: z.string().min(1),
                        revision: z.string().min(1),
                      })
                      .strict(),
                  )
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
                sessionId: z.string().min(1),
                messageId: z.string().min(1),
                reference: z
                  .object({
                    providerId: z.string().min(1),
                    resourceId: z.string().min(1),
                    title: z.string().min(1),
                    revision: z.string().optional(),
                  })
                  .strict(),
              })
              .strict(),
          )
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
        error: z.string().optional(),
        progress: z
          .object({
            label: z.string().min(1),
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
        html: z.string(),
        width: z.number().int().min(24).optional(),
        height: z.number().int().min(24).optional(),
      })
      .strict()
      .optional(),
    title: text,
    badge: z.string().optional(),
    children: z.array(node),
  })
  .strict();

function countValues(value: unknown): number {
  const pending = [value];
  const seen = new Set<object>();
  let count = 0;
  while (pending.length) {
    const current = pending.pop();
    ++count;
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    for (const child of Object.values(current)) pending.push(child);
  }
  return count;
}

export type ExecutableUi = Omit<PluginUiContribution, "slot"> &
  Pick<PluginUiDescriptor, "slot" | "slotId">;

type RegisteredUi = {
  owner: string;
  contribution: ExecutableUi;
  signal: AbortSignal;
};
const mountedUiKey = (request: PluginUiRequest) =>
  JSON.stringify([
    request.id,
    request.mountId,
    request.projectId,
    request.sessionId,
    request.resource,
    request.presentation,
    request.toolCallId,
    request.approvalId,
  ]);

const describeUi: (
  entry: Pick<RegisteredUi, "owner" | "contribution">,
) => PluginUiDescriptor = ({
  owner,
  contribution: {
    id,
    slot,
    slotId,
    workModes,
    beforeComposerLayout,
    composerMode,
    scope,
    toolNames,
    icon,
    accepts,
    frontend,
    hostRenderer,
    messagePresentation,
    messageRenderer,
    contentDirective,
    sandboxDocuments,
    restoreVersion,
    prepareOnRestore,
    nativeCapabilities,
    nativeHandlers,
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
  ...(slot === "yomni.ui.panel" || slot === "yomni.conversation.before-composer"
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
  slotId: slotId ?? legacyUiSlotId(slot),
  ...(workModes ? { workModes: [...workModes] } : {}),
  ...(beforeComposerLayout ? { beforeComposerLayout } : {}),
  ...(composerMode ? { composerMode: structuredClone(composerMode) } : {}),
  ...(frontend ? { frontend } : {}),
  ...(hostRenderer ? { hostRenderer } : {}),
  ...(messagePresentation ? { messagePresentation } : {}),
  ...(messageRenderer ? { messageRenderer } : {}),
  ...(contentDirective ? { contentDirective } : {}),
  ...(sandboxDocuments ? { sandboxDocuments } : {}),
  ...(restoreVersion ? { restoreVersion } : {}),
  ...(prepareOnRestore ? { prepareOnRestore } : {}),
  ...(nativeCapabilities ? { nativeCapabilities } : {}),
  ...(nativeHandlers ? { nativeHandlers: { ...nativeHandlers } } : {}),
  ...(audioInput ? { audioInput } : {}),
  ...(accepts ? { accepts } : {}),
  ...(toolNames ? { toolNames } : {}),
  ...(icon ? { icon } : {}),
});

export class UiRegistry {
  private readonly mounts = new Map<
    string,
    { entry: RegisteredUi; request: PluginUiRequest; context: ToolContext }
  >();
  private calls = new Set<{
    owner: string;
    context: ToolContext;
    controller: AbortController;
  }>();
  private entries = new Map<string, RegisteredUi>();
  private readonly directory: SlotRegistry;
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
    private readonly retainExecution: (
      owner: string,
      work: Promise<unknown>,
    ) => void = () => {},
    directory?: SlotRegistry,
  ) {
    this.directory =
      directory ??
      new SlotRegistry((owner, project) => this.available(owner, project));
  }
  private retained<T>(
    owner: string,
    operation: () => T | PromiseLike<T>,
  ): Promise<T> {
    const work = new Promise<T>((resolve) => resolve(operation()));
    this.retainExecution(owner, work);
    return work;
  }
  register(
    owner: string,
    input: ExecutableUi,
    signal: AbortSignal,
    target?: { slot: string; version: number },
    content?: Readonly<Record<string, unknown>>,
    commands?: readonly string[],
  ): () => void {
    const contribution = {
      ...input,
      slotId: target?.slot ?? legacyUiSlotId(input.slot),
      requiredPermissions: Object.freeze([...input.requiredPermissions]),
      ...(input.nativeHandlers
        ? { nativeHandlers: Object.freeze({ ...input.nativeHandlers }) }
        : {}),
      ...(input.commands
        ? { commands: Object.freeze([...input.commands]) }
        : {}),
    };
    if (
      contribution.slot === "yomni.conversation.header" &&
      (!contribution.hostRenderer || contribution.frontend)
    )
      throw new Error("Header entries must own their UI; use hostRenderer");
    if (contribution.slot === "yomni.ui.workbench" && contribution.frontend)
      throw new Error(
        "Workbenches must render in the host; use hostRenderer instead of frontend",
      );
    if (contribution.workModes !== undefined &&
      (!["yomni.conversation.header", "yomni.conversation.before-composer"].includes(contribution.slot) ||
        !Array.isArray(contribution.workModes) || !contribution.workModes.length ||
        contribution.workModes.some(mode => mode !== "office" && mode !== "coding")))
      throw new Error("Invalid conversation work modes or UI slot");
    if (
      contribution.beforeComposerLayout !== undefined &&
      (contribution.beforeComposerLayout !== "floating" ||
        contribution.slot !== "yomni.conversation.before-composer")
    )
      throw new Error("Floating layout requires a before-composer UI slot");
    if (contribution.composerMode !== undefined) {
      if (
        contribution.slot !== "yomni.conversation.before-composer" ||
        !contribution.actions?.includes(contribution.composerMode.action)
      )
        throw new Error("Composer mode requires a before-composer UI action");
      const { locales, ...metadata } = z
        .object({
          title: z.string().min(1),
          description: z.string().optional(),
          locales: z
            .record(
              z
                .object({
                  name: z.string().optional(),
                  title: z.string().min(1).optional(),
                  description: z.string().optional(),
                })
                .strict(),
            )
            .optional(),
          alias: z.string().regex(/^[a-z][a-z0-9-]*$/),
          icon: z.string().min(1).optional(),
          action: z.string().min(1),
        })
        .strict()
        .parse(contribution.composerMode);
      const { icon, ...modeMetadata } = metadata;
      contribution.composerMode = {
        ...modeMetadata,
        ...(icon !== undefined ? { icon } : {}),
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
        contribution.slot !== "yomni.ui.panel" ||
        !contribution.hostRenderer ||
        contribution.nativeCapabilities?.some(
          (capability) => capability !== "web-preview",
        ))
    )
      throw new Error("Message presentation requires a trusted panel renderer");
    if (
      contribution.messageRenderer !== undefined &&
      (!contribution.messagePresentation || typeof contribution.messageRenderer !== "string" ||
        !contribution.messageRenderer)
    )
      throw new Error("A message renderer requires a message-capable panel");
    if (
      contribution.contentDirective !== undefined &&
      (!/^[a-z][a-z0-9-]*$/.test(contribution.contentDirective) ||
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
        contribution.slot !== "yomni.ui.panel" ||
        !contribution.requiredPermissions.includes("yomni.browser.control"))
    )
      throw new Error(
        "Sandbox documents require a trusted panel and browser.control",
      );
    if (contribution.prepareOnRestore !== undefined && (
      !contribution.restoreVersion || !contribution.hostRenderer ||
      contribution.slot !== "yomni.ui.panel" || contribution.scope === "project" ||
      contribution.frontend || contribution.nativeCapabilities?.length ||
      contribution.sandboxDocuments
    )) throw new Error("Background restore requires a restorable, host-rendered conversation panel without native capabilities");
    if (contribution.prepareOnRestore !== undefined) {
      const { commands, resources } = z.object({
        resources: z.literal(true).optional(),
        commands: z.array(z.string().min(1).max(120)).max(8).optional(),
      }).strict().parse(contribution.prepareOnRestore);
      if (commands?.some(id => !contribution.commands?.includes(id)))
        throw new Error("Restore preparation requires declared commands");
      contribution.prepareOnRestore = Object.freeze(
        { ...(resources ? { resources } : {}), ...(commands ? { commands: Object.freeze([...new Set(commands)]) } : {}) },
      );
    }
    if (contribution.restoreVersion !== undefined) {
      contribution.restoreVersion = z
        .number()
        .int()
        .min(1)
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
            maxInputChars: z.number().int().min(1).optional(),
            maxResultChars: z.number().int().min(1).optional(),
            maxResultValues: z.number().int().min(1).optional(),
            timeoutMs: z.number().int().min(0).optional(),
          })
          .strict()
          .parse(contribution.commandLimits),
      );
    }
    if (contribution.viewLimits !== undefined) {
      const limits = z
        .object({
          maxChars: z.number().int().min(1),
          maxValues: z.number().int().min(1),
        })
        .strict()
        .parse(contribution.viewLimits);
      contribution.viewLimits = Object.freeze({ ...limits });
    }
    if (contribution.readOnlyActions !== undefined) {
      const actions = z
        .array(z.string().min(1))
        .parse(contribution.readOnlyActions);
      if (actions.some((action) => !contribution.actions?.includes(action)))
        throw new Error("Read-only UI actions must be declared actions");
      contribution.readOnlyActions = Object.freeze([...actions]);
    }
    if (contribution.actionLimits !== undefined) {
      const limits = z
        .object({
          maxValueChars: z.number().int().min(1),
          timeoutMs: z.number().int().min(0).optional(),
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
        contribution.slot !== "yomni.ui.panel" ||
        !contribution.nativeCapabilities?.includes("terminal"))
    )
      throw new Error("Terminal binding requires a native terminal panel");
    if (
      !contribution.id.startsWith(owner + ".") ||
      this.entries.has(contribution.id)
    )
      throw new Error("Invalid or duplicate UI contribution ID");
    if (
      (!target &&
        !(PLUGIN_UI_POSITIONS as readonly string[]).includes(
          contribution.slot,
        )) ||
      typeof contribution.render !== "function"
    )
      throw new Error("Invalid UI contribution");
    if (
      contribution.scope !== undefined &&
      (!["project", "conversation"].includes(contribution.scope) ||
        !["yomni.ui.panel", "yomni.conversation.before-composer"].includes(
          contribution.slot,
        ))
    )
      throw new Error(
        "Project scope requires a panel or before-composer contribution",
      );
    if (contribution.slot === "yomni.ui.workbench") {
      z.object({
        title: z.string().min(1),
        icon: z
          .enum([
            "box",
            "calendar",
            "clock",
            "files",
            "network",
            "waypoints",
            "kanban",
            "inbox",
          ])
          .optional(),
        order: z.number().int().optional(),
        locales: z
          .record(z.object({ title: z.string().optional() }).strict())
          .optional(),
      })
        .strict()
        .parse(contribution.workbench);
    } else if (contribution.workbench)
      throw new Error("Workbench metadata requires workbench slot");
    if (contribution.conversationView) {
      if (
        contribution.slot !== "yomni.ui.workbench" ||
        !contribution.hostRenderer
      )
        throw new Error("Conversation view requires a host-rendered workbench");
      if (!contribution.requiredPermissions.includes("yomni.history.read"))
        throw new Error("Conversation view requires yomni.history.read");
      const metadata = z
        .object({
          title: z.string().min(1),
          placement: z.enum(["conversation", "workbench"]).optional(),
          canvasOnly: z.boolean().optional(),
          materials: z.boolean().optional(),
          nativeRequests: z.boolean().optional(),
          nativeComposer: z.boolean().optional(),
          draftCommitAction: z.string().min(1).optional(),
          draftStageAction: z.string().min(1).optional(),
          followupStageAction: z.string().min(1).optional(),
          draftReferencesAction: z.string().min(1).optional(),
          materialDropAction: z.string().min(1).optional(),
          sessionMountAction: z.string().min(1).optional(),
          locales: z
            .record(z.object({ title: z.string().optional() }).strict())
            .optional(),
        })
        .strict()
        .parse(contribution.conversationView);
      if (
        metadata.nativeRequests &&
        (metadata.placement !== "workbench" ||
          !contribution.requiredPermissions.includes("yomni.models.generate"))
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
          !contribution.requiredPermissions.includes("yomni.storage.write"))
      )
        throw new Error(
          "Draft commit requires a declared native-composer storage action",
        );
      if (
        metadata.draftStageAction &&
        (!metadata.nativeComposer ||
          !contribution.actions?.includes(metadata.draftStageAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("yomni.storage.write"))
      )
        throw new Error(
          "Draft staging requires a declared native-composer storage action",
        );
      if (
        metadata.draftReferencesAction &&
        (!metadata.nativeComposer ||
          !contribution.actions?.includes(metadata.draftReferencesAction) ||
          !contribution.act ||
          !contribution.requiredPermissions.includes("yomni.storage.write"))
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
          !contribution.requiredPermissions.includes("yomni.storage.write"))
      )
        throw new Error(
          "Follow-up staging requires a declared native-composer reference storage action",
        );
      if (
        metadata.materials &&
        (metadata.placement !== "workbench" ||
          !contribution.requiredPermissions.includes("yomni.storage.write"))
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
          !contribution.requiredPermissions.includes("yomni.storage.write") ||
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

    if (
      contribution.stageId &&
      (contribution.slot !== "yomni.ui.panel" ||
        !contribution.stageId.startsWith(`${owner}.`) ||
        !contribution.stageId)
    )
      throw new Error("Stage panel must reference its own plugin stage");
    if (contribution.stage) {
      if (contribution.slot !== "yomni.conversation.stage")
        throw new Error("Stage metadata requires conversation.stage slot");
      if (!contribution.frontend)
        throw new Error("Conversation stage requires a plugin frontend");
      z.object({
        title: z.string().min(1),
        embedded: z.boolean().optional(),
        image: z
          .string()
          .regex(/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/)
          .optional(),
        composerLayout: z
          .object({
            width: z.number().min(320),
            compactBottom: z.number().min(0),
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
          .record(z.object({ title: z.string().optional() }))
          .optional(),
      })
        .strict()
        .parse(contribution.stage);
    } else if (contribution.slot === "yomni.conversation.stage")
      throw new Error("Conversation stage requires stage metadata");
    if (
      contribution.accepts &&
      (contribution.slot !== "yomni.ui.panel" ||
        !["web", "file"].includes(contribution.accepts))
    )
      throw new Error("Invalid panel capability");
    if (contribution.audioInput) {
      z.object({
        contributionId: z.string().min(1),
        prepareCommand: z.string().min(1).optional(),
      })
        .strict()
        .parse(contribution.audioInput);
      if (
        contribution.audioInput.prepareCommand &&
        !contribution.commands?.includes(contribution.audioInput.prepareCommand)
      )
        throw new Error("Audio preparation command must be declared");
      if (
        contribution.slot !== "yomni.conversation.composer" ||
        !contribution.audioInput.contributionId.startsWith(owner + ".") ||
        !contribution.requiredPermissions.includes("yomni.audio.record")
      )
        throw new Error("Invalid audio input capability");
    }
    if (
      contribution.nativeCapabilities &&
      (!Array.isArray(contribution.nativeCapabilities) ||
        new Set(contribution.nativeCapabilities).size !==
          contribution.nativeCapabilities.length ||
        contribution.nativeCapabilities.some(
          (value) => !["web-preview", "terminal"].includes(value),
        ) ||
        contribution.slot !== "yomni.ui.panel" ||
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
              value === "terminal"
                ? "yomni.process.spawn"
                : "yomni.network.fetch",
            ),
        ))
    )
      throw new Error("Invalid native UI capability");
    if (contribution.nativeHandlers) {
      const handlers = z
        .object({ browserExtensions: z.string().min(1).optional() })
        .strict()
        .parse(contribution.nativeHandlers);
      if (
        !contribution.nativeCapabilities?.includes("web-preview") ||
        Object.values(handlers).some(
          (command) =>
            command !== undefined && !contribution.commands?.includes(command),
        )
      )
        throw new Error("Native handlers must use declared page commands");
    }
    if (
      contribution.persistentSession &&
      (!contribution.requiredPermissions.includes("yomni.browser.control") ||
        contribution.slot !== "yomni.ui.panel")
    )
      throw new Error("Persistent session requires browser control permission");
    if (contribution.launcher) {
      if (contribution.slot !== "yomni.ui.panel")
        throw new Error("Launcher requires panel slot");
      z.object({
        multiple: z.boolean().optional(),
        image: z
          .string()
          .regex(/^data:image\/(png|webp);base64,[A-Za-z0-9+/=]+$/)
          .optional(),
        title: z.string().min(1),
        description: z.string().optional(),
        locales: z
          .record(
            z.object({
              title: z.string().optional(),
              description: z.string().optional(),
            }),
          )
          .optional(),
        icon: z.enum(PANEL_LAUNCHER_ICONS).optional(),
        contentIcon: z.literal("file").optional(),
        defaultRegion: z.enum(["right", "bottom"]).optional(),
        defaultOrder: z.number().int().optional(),
      })
        .strict()
        .parse(contribution.launcher);
    }
    const entry = { owner, contribution, signal };
    this.entries.set(contribution.id, entry);
    let removePosition: () => void;
    try {
      const descriptor = describeUi(entry);
      removePosition = this.directory.project(
        owner,
        {
          id: contribution.id,
          target: target ?? { slot: descriptor.slotId!, version: 1 },
          content: {
            ...content,
            renderer: contribution.id,
            descriptor,
            ...(descriptor.toolNames
              ? { toolNames: descriptor.toolNames }
              : {}),
          },
          commands: commands ?? [],
        },
        contribution.slot,
        !target,
      );
    } catch (cause) {
      if (this.entries.get(contribution.id) === entry)
        this.entries.delete(contribution.id);
      throw cause;
    }
    return () => {
      for (const mounted of this.mounts.values()) {
        if (mounted.entry === entry)
          void this.unmount(mounted.request).catch(() => {});
      }
      if (this.entries.get(contribution.id) === entry)
        this.entries.delete(contribution.id);
      removePosition();
    };
  }
  list(projectId: string, descriptorId?: string): PluginUiDescriptor[] {
    return this.directory
      .catalog(UI_DESCRIPTOR_KIND, projectId, descriptorId)
      .contributions.map((item) => ({
        ...(item.content.descriptor as unknown as PluginUiDescriptor),
        owner: item.owner,
      }));
  }
  reconcile(): void {
    for (const call of this.calls)
      if (!this.available(call.owner, call.context.projectId))
        call.controller.abort(new Error("UI contribution disabled"));
  }
  bindTerminal(
    request: PluginUiRequest,
    context: ToolContext,
  ): import("@yomni/contracts").PluginTerminalPort {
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
      get processId() { return port.processId; },
      assertAvailable: () => {
        check();
        port.assertAvailable?.();
      },
      pauseOutput: () => {
        check();
        const release = port.pauseOutput?.();
        if (!release) return;
        const signal = AbortSignal.any([context.signal, entry!.signal]);
        const resume = () => {
          signal.removeEventListener("abort", resume);
          release();
        };
        signal.addEventListener("abort", resume, { once: true });
        if (signal.aborted) resume();
        return resume;
      },
      close: (options) => options ? port.close?.(options) : port.close?.(),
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
      const view = await this.execute(request, {
        ...context,
        signal: AbortSignal.any([context.signal, controller.signal]),
      });
      if (
        request.mountId &&
        this.entries.get(request.id) === entry &&
        !entry.signal.aborted
      )
        this.mounts.set(mountedUiKey(request), {
          entry,
          request: structuredClone(request),
          context: { ...context },
        });
      return view;
    } finally {
      this.calls.delete(call);
    }
  }
  mountedContext(request: PluginUiRequest): ToolContext | undefined {
    return this.mounts.get(mountedUiKey(request))?.context;
  }
  async unmount(
    request: PluginUiRequest,
    _context?: ToolContext,
  ): Promise<void> {
    const key = mountedUiKey(request);
    const mounted = this.mounts.get(key);
    this.mounts.delete(key);
    const entry = this.entries.get(request.id);
    if (
      !request.mountId ||
      !mounted ||
      mounted.entry !== entry ||
      entry.signal.aborted ||
      !entry?.contribution.unmount ||
      !this.available(entry.owner, mounted.context.projectId)
    )
      return;
    const context = mounted.context;
    const unmount = entry.contribution.unmount;
    const signal = entry.signal;
    const operation = this.retained(entry.owner, () =>
      unmount(structuredClone(request), {
        ...context,
        signal,
      }),
    );
    await cancellable(operation, signal);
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
      (limits?.maxInputChars !== undefined &&
        encoded.length > limits.maxInputChars)
    )
      throw new Error("Command input exceeds declared limit");
    const controller = new AbortController();
    const cancelDeadline = scheduleDeadline(limits?.timeoutMs, () =>
      controller.abort(
        new DOMException("The operation timed out", "TimeoutError"),
      ),
    );
    const signal = AbortSignal.any([
      context.signal,
      controller.signal,
      entry.signal,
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
        if (
          limits?.maxResultValues !== undefined &&
          countValues(result) > limits.maxResultValues
        )
          throw new Error("Command result too complex");
        if (
          limits?.maxResultChars !== undefined &&
          JSON.stringify(result ?? null).length > limits.maxResultChars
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
      cancelDeadline();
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
    const controller = new AbortController();
    const cancelDeadline = scheduleDeadline(
      request.action ? entry.contribution.actionLimits?.timeoutMs : undefined,
      () =>
        controller.abort(
          new DOMException("The operation timed out", "TimeoutError"),
        ),
    );
    const signal = AbortSignal.any([
      context.signal,
      entry.signal,
      controller.signal,
    ]);
    try {
      const current = { ...context, signal };
      if (request.action) {
        if (
          entry.contribution.actionLimits?.maxValueChars !== undefined &&
          (request.action.value?.length ?? 0) >
            entry.contribution.actionLimits.maxValueChars
        )
          throw new Error("UI action exceeds declared input limit");
        if (
          entry.contribution.slot === "yomni.tool.approval" ||
          (entry.contribution.slot === "yomni.tool.result" &&
            (!request.toolCallId || !request.tool)) ||
          !entry.contribution.actions?.includes(request.action.id) ||
          !entry.contribution.act
        )
          throw new Error("UI action unavailable");
        await cancellable(
          this.retained(entry.owner, () =>
            entry.contribution.act!(request.action!, current, request),
          ),
          signal,
        );
      }
      const view = await cancellable(
        this.retained(entry.owner, () =>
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
        ),
        signal,
      );
      if (
        this.entries.get(request.id) !== entry ||
        !this.available(entry.owner, context.projectId)
      )
        throw new Error("UI contribution disabled");
      const encodedView = JSON.stringify(view);
      if (
        entry.contribution.viewLimits?.maxValues !== undefined &&
        countValues(view) > entry.contribution.viewLimits.maxValues
      )
        throw new Error("UI view too complex");
      if (
        entry.contribution.viewLimits?.maxChars !== undefined &&
        encodedView.length > entry.contribution.viewLimits.maxChars
      )
        throw new Error("UI view too large");
      const parsed = viewSchema.parse(view) as PluginUiView;
      for (const draft of parsed.conversationView?.composerDrafts ?? []) {
        if (
          draft.consumedReferences?.length &&
          (!entry.contribution.conversationView?.draftReferencesAction ||
            draft.consumedReferences.some(
              (reference) =>
                !reference.providerId.startsWith(entry.owner + "."),
            ))
        )
          throw new Error(
            "Consumed draft references outside declared plugin scope",
          );
      }
      if (
        parsed.surface &&
        ![
          "yomni.conversation.composer",
          "yomni.conversation.composer.dock",
          "yomni.sidebar.footer.action",
          "yomni.settings.general.item",
          "yomni.settings.theme.item",
          "yomni.window.overlay",
        ].includes(entry.contribution.slot)
      )
        throw new Error("Document requires an embedded surface slot");
      return parsed;
    } finally {
      cancelDeadline();
    }
  }
}
