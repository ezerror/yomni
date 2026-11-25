import { composerAttachments } from "./attachments";
import { composerDraftEdits } from "./draft-edits";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { z } from "zod";
import type {
  PluginContext,
  PluginModule,
  PluginPermissionDefinition,
  PluginServiceMethod,
  ServiceCallContext,
  ServiceCallScope,
} from "@yomni/contracts/plugin";
import type {
  NativeComposerDraftBinding,
  NativeConversationReceipt,
  SessionId,
} from "@yomni/contracts";
import { assertServiceCallPermissions } from "@yomni/plugin-sdk";
import { createComposerInputs } from "./inputs";
import type { RunExecutionInput } from "@yomni/contracts/run-execution";
import { conversationWorkflowClient } from "@yomni/plugin-sdk/conversation-workflow";
import {
  COMPOSER_DRAFTS_CONTRACT,
  COMPOSER_READ_PERMISSION as READ,
  COMPOSER_WRITE_PERMISSION as WRITE,
} from "@yomni/contracts/composer-drafts";
import type { PluginUiFrameSnapshot } from "@yomni/contracts/ui-frames";
import { ComposerStartJournal, type ComposerStartScope } from "./start-journal";
import manifest from "../yomni-manifest.json";
const bindingSchema = z
  .object({
    surfaceId: z.string().min(1),
    projectId: z.string().optional(),
    workbenchId: z.string().min(1),
    workspaceKey: z.string().min(1),
    draftId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    reference: z
      .object({
        providerId: z.string(),
        resourceId: z.string(),
        title: z.string(),
        revision: z.string().optional(),
      })
      .strict(),
    consumedReferences: z
      .array(
        z
          .object({
            providerId: z.string(),
            resourceId: z.string(),
            revision: z.string(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
const lookupInput = z.object({ binding: bindingSchema }).strict();
const startInput = lookupInput
  .extend({ input: z.record(z.unknown()) })
  .strict();
const commitInput = lookupInput
  .extend({
    started: z
      .object({ sessionId: z.string().uuid(), runId: z.string().uuid() })
      .strict(),
  })
  .strict();
const requestReceiptInput = commitInput.pick({ started: true }).strict();
export const activate: PluginModule["activate"] = async (host) => {
  const journal = new ComposerStartJournal(
    join(host.storagePath, "draft-starts.json"),
  );
  host.lifetime.finalize(() => journal.flush());
  host.lifetime.defer(() => journal.flush());
  const handle = (alias: string) => {
    const value = host.services?.[alias];
    if (!value)
      throw new Error(
        `Enable and connect the ${alias} service before starting a draft`,
      );
    return value;
  };
  const scope = (context: ServiceCallContext): ServiceCallScope => ({
    ...(context.projectId ? { projectId: context.projectId } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    signal: context.signal,
  });
  const inputs = createComposerInputs(host);
  const workflow = conversationWorkflowClient({
    query: handle("workflowQuery"),
  });
  const frames = handle("uiFrames"),
    runCommands = handle("runCommands");
  async function validate(
    binding: NativeComposerDraftBinding,
    context: ServiceCallContext,
    draftRequired = true,
  ) {
    context.signal.throwIfAborted();
    const frame = (await frames.call(
      "snapshot",
      { id: binding.surfaceId },
      scope(context),
    )) as PluginUiFrameSnapshot;
    const descriptor = frame.descriptor,
      view = frame.view.conversationView;
    if (
      !frame.visible ||
      "kind" in frame.request ||
      frame.request.id !== binding.workbenchId ||
      descriptor?.id !== binding.workbenchId ||
      descriptor.owner !== frame.owner ||
      !descriptor.conversationView?.nativeComposer ||
      !descriptor.conversationView.nativeRequests ||
      descriptor.conversationView.placement !== "workbench" ||
      !isDeepStrictEqual(frame.bindings[binding.draftId], binding)
    )
      throw new Error(
        "The composer view changed; refresh the draft before continuing",
      );
    const draft = view?.composerDrafts?.find(
      (item) => item.id === binding.draftId,
    );
    if (
      draftRequired &&
      (view?.workspaceKey !== binding.workspaceKey ||
        !draft ||
        draft.revision !== binding.revision ||
        !isDeepStrictEqual(draft.reference, binding.reference) ||
        !isDeepStrictEqual(
          draft.consumedReferences ?? [],
          binding.consumedReferences ?? [],
        ))
    )
      throw new Error("The draft sources changed; refresh before starting it");
    if (draftRequired) {
      const providers = await inputs.list({ ...context, ...frame.scope });
      if (
        [binding.reference, ...(binding.consumedReferences ?? [])].some(
          (reference) =>
            !providers.some(
              (provider) =>
                provider.id === reference.providerId &&
                provider.owner === frame.owner,
            ),
        )
      )
        throw new Error(
          "The draft reference provider is unavailable; enable its plugin and retry",
        );
    }
    const identity: ComposerStartScope = {
      owner: frame.owner,
      ...(frame.scope.projectId ? { projectId: frame.scope.projectId } : {}),
      workbenchId: binding.workbenchId,
      workspaceKey: binding.workspaceKey,
      draftId: binding.draftId,
      revision: binding.revision,
    };
    return { frame, identity };
  }
  async function receipt(
    started: { sessionId: string; runId: string },
    projectId: string | undefined,
    context: ServiceCallContext,
    recordedMessage?: string,
    compiled = true,
  ): Promise<NativeConversationReceipt> {
    const conversation = await workflow
      .withScope({
        ...(projectId ? { projectId } : {}),
        sessionId: started.sessionId,
        signal: context.signal,
      })
      .get(started.sessionId as SessionId);
    const messageId = recordedMessage ?? conversation?.run?.startMessageId;
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.projectId !== projectId ||
      (!recordedMessage && conversation.run?.runId !== started.runId) ||
      !messageId ||
      !conversation.messages.some(
        (message) =>
          message.id === messageId &&
          message.role === "user" &&
          (!compiled || message.contextMode === "compiled"),
      )
    )
      throw new Error(
        compiled
          ? "The draft startup receipt is unavailable; inspect the existing conversation before trying again"
          : "Native conversation startup identity unavailable",
      );
    return { sessionId: conversation.id, runId: started.runId, messageId };
  }
  const method = (
    permission: string,
    operation: (
      input: unknown,
      context: ServiceCallContext,
    ) => Promise<unknown>,
    readOnly = false,
  ): PluginServiceMethod => ({
    requiredPermissions: [permission],
    timeoutMs: 120000,
    async call(raw, context) {
      assertServiceCallPermissions(context, [permission], { readOnly });
      return operation(raw, context);
    },
  });
  return {
    slots: manifest.declarations.provides.slots as import("@yomni/contracts").PluginSlotDefinition[],
    slotContributions: manifest.declarations.consumes.slots as import("@yomni/contracts").PluginSlotContribution[],
    permissions: manifest.declarations.provides
      .permissions as PluginPermissionDefinition[],
    services: {
      ...inputs.services,
      "yomni.composer.attachments": composerAttachments(host),
      "yomni.composer.draft-edits": composerDraftEdits(host, inputs.ownsReference),
      "yomni.composer.drafts": {
        ...COMPOSER_DRAFTS_CONTRACT,
        methods: {
          requestReceipt: method(
            READ,
            async (raw, context) => {
              const { started } = requestReceiptInput.parse(raw);
              return receipt(
                started,
                context.projectId,
                context,
                undefined,
                false,
              );
            },
            true,
          ),
          lookup: method(
            READ,
            async (raw, context) => {
              const { binding } = lookupInput.parse(raw);
              const first = await validate(
                  binding as NativeComposerDraftBinding,
                  context,
                  false,
                ),
                record = await journal.lookup(first.identity);
              await validate(
                binding as NativeComposerDraftBinding,
                context,
                true,
              );
              if (record && record.revision !== binding.revision)
                throw new Error(
                  "Draft sources changed after startup; inspect the existing conversation without resending",
                );
              return record;
            },
            true,
          ),
          start: method(WRITE, async (raw, context) => {
            const value = startInput.parse(raw),
              binding = value.binding as NativeComposerDraftBinding;
            const { identity } = await validate(binding, context);
            if (value.input.contextMode !== "compiled")
              throw new Error(
                "Compile the selected draft context before starting it",
              );
            if (Object.hasOwn(value.input, "projectId"))
              throw new Error(
                "The current composer frame selects the project scope",
              );
            const sessionId = z.string().uuid().parse(value.input.sessionId);
            const input = {
              ...value.input,
              ...(identity.projectId ? { projectId: identity.projectId } : {}),
              sessionId,
            } as RunExecutionInput;
            return journal.start(
              identity,
              async () => {
                await validate(binding, context);
              },
              async () => {
                const started = (await runCommands.call(
                  "start",
                  { args: [input] },
                  {
                    ...(identity.projectId
                      ? { projectId: identity.projectId }
                      : {}),
                    sessionId,
                    signal: context.signal,
                  },
                )) as import("@yomni/contracts").StartedRun;
                return receipt(
                  { sessionId, runId: started.runId },
                  identity.projectId,
                  context,
                );
              },
            );
          }),
          commit: method(WRITE, async (raw, context) => {
            const value = commitInput.parse(raw),
              binding = value.binding as NativeComposerDraftBinding;
            const { identity, frame } = await validate(binding, context, false),
              record = await journal.lookup(identity);
            if (
              !record?.receipt ||
              record.revision !== binding.revision ||
              record.receipt.sessionId !== value.started.sessionId ||
              record.receipt.runId !== value.started.runId
            )
              throw new Error(
                "Recover the draft's recorded startup receipt before binding the conversation",
              );
            const result = await receipt(
              value.started,
              identity.projectId,
              context,
              record.receipt.messageId,
            );
            const action =
              frame.descriptor?.conversationView?.draftCommitAction;
            if (!action)
              throw new Error(
                "The draft view no longer supports attaching the started conversation",
              );
            await validate(binding, context, false);
            await frames.call(
              "action",
              {
                id: binding.surfaceId,
                action: {
                  id: action,
                  value: JSON.stringify({
                    canvasId: binding.workspaceKey,
                    draftId: binding.draftId,
                    revision: binding.revision,
                    sessionId: result.sessionId,
                    messageId: result.messageId,
                  }),
                },
              },
              scope(context),
            );
            return result;
          }),
        },
      },
    },
  };
};
