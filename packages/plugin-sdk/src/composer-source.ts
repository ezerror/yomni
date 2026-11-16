import type { ToolContext } from "@yomni/contracts/agent";
import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  PluginContext,
  PluginContributions,
  PluginService,
} from "@yomni/contracts/plugin";
import {
  COMPOSER_SOURCE_CONTRACT,
  COMPOSER_OPERATIONS_CONTRACT,
  type ComposerContribution,
  type ComposerSourceCatalog,
  type ComposerSourceDefinition,
  type ComposerSourceInvocation,
  type ComposerRequest,
  type ComposerOperation,
} from "@yomni/contracts/composer";
import { assertServiceCallPermissions } from "./service-authority";
import {
  composerDescriptorSchema,
  composerRequestSchema,
  composerOutputSchemas,
} from "./composer-validation";
export {
  composerDescriptorSchema,
  composerRequestSchema,
  composerOutputSchemas,
} from "./composer-validation";
export * from "@yomni/contracts/composer";

/** Converts local callbacks into one ordinary producer service. Identity binding remains generic. */
export function createComposerSource(
  host: PluginContext,
  entries: readonly ComposerContribution[],
): PluginService {
  const callbacks = new Map<string, ComposerContribution>();
  const definitions: ComposerSourceDefinition[] = entries.map((entry) => {
    const descriptor = composerDescriptorSchema.parse(entry);
    if (!entry.id.startsWith(host.pluginId + ".") || callbacks.has(entry.id))
      throw new Error("Invalid composer ownership or duplicate ID");
    if (
      descriptor.configurationUiId &&
      !descriptor.configurationUiId.startsWith(host.pluginId + ".")
    )
      throw new Error("Invalid composer configuration ownership");
    if (
      entry.requiredPermissions.some(
        (permission) => !host.grantedPermissions.has(permission),
      )
    )
      throw new Error("Composer permission is not held by its producer");
    if (
      entry.kind === "mentionProvider"
        ? !entry.search || !entry.resolve
        : !entry.execute
    )
      throw new Error("Missing composer handler");
    if (
      entry.handlesSubmit &&
      (!entry.submit ||
        !entry.requiredPermissions.includes("yomni.runs.schedule") ||
        !entry.requiredPermissions.includes("yomni.runs.delegate"))
    )
      throw new Error(
        "Submission routing requires scheduling and delegation permissions",
      );
    if (
      entry.audioInput &&
      (entry.kind !== "action" ||
        !entry.requiredPermissions.includes("yomni.audio.record"))
    )
      throw new Error(
        "Audio input requires an action and audio.record permission",
      );
    callbacks.set(entry.id, entry);
    return {
      ...descriptor,
      requiredPermissions: [...entry.requiredPermissions],
    } as ComposerSourceDefinition;
  });
  const revision = createHash("sha256")
    .update(JSON.stringify(definitions))
    .digest("hex");
  const catalog: ComposerSourceCatalog = { revision, definitions };
  return {
    ...COMPOSER_SOURCE_CONTRACT,
    methods: {
      catalog: {
        requiredPermissions: ["yomni.composer.read"],
        call: async (input, context) => {
          z.object({}).strict().parse(input);
          assertServiceCallPermissions(context, ["yomni.composer.read"], {
            readOnly: true,
          });
          return structuredClone(catalog);
        },
      },
      call: {
        requiredPermissions: ["yomni.composer.coordinate"],

        call: async (raw, context) => {
          const input = z
            .object({
              id: z.string().min(1).max(200),
              operation: z.enum(["search", "execute", "resolve", "submit"]),
              revision: z.string(),
              request: z.unknown(),
              requestId: z.string().uuid().optional(),
              context: z
                .object({
                  operationId: z.string().uuid(),
                  workspacePath: z.string().min(1).max(4096).optional(),
                })
                .strict(),
            })
            .strict()
            .parse(raw) as ComposerSourceInvocation;
          const readOnly =
            input.operation === "search" || input.operation === "resolve";
          assertServiceCallPermissions(context, ["yomni.composer.coordinate"], {
            readOnly,
          });
          if (
            !Object.values(
              context.callerAuthority!.manifest.provides ?? {},
            ).some(
              (offer) =>
                offer.contract === COMPOSER_OPERATIONS_CONTRACT.contract &&
                offer.apiVersion === 1 &&
                (offer.transport ?? "clone") === "clone",
            )
          )
            throw new Error(
              "A declared composer coordinator must invoke input providers",
            );
          if (input.revision !== revision)
            throw new Error(
              "Composer source changed; refresh the input and retry",
            );
          const entry = callbacks.get(input.id),
            handler = entry?.[input.operation];
          if (!entry || !handler)
            throw new Error("Composer operation is unavailable");
          if (
            entry.requiredPermissions.some(
              (permission) => !host.grantedPermissions.has(permission),
            )
          )
            throw new Error(
              "Composer producer permissions changed; review its permissions and retry",
            );
          const request = composerRequestSchema.parse(
            input.request,
          ) as ComposerRequest;
          if (
            input.operation === "submit" &&
            (!entry.handlesSubmit ||
              context.sessionId ||
              !request.selection ||
              (request.contextMode === "compiled") !==
                (request.contextInput !== undefined))
          )
            throw new Error("Invalid new-conversation submission");
          if (
            (request.audio || request.audioSession || request.audioTask) &&
            (input.operation !== "execute" || !entry.audioInput)
          )
            throw new Error("Audio input unavailable for this contribution");
          if (
            request.audioSession?.operation === "chunk" &&
            (!request.audio || request.audioSession.sequence === undefined)
          )
            throw new Error("Audio chunk and sequence required");
          if (
            request.audioSession?.operation === "close" &&
            (request.audio || request.audioTask)
          )
            throw new Error("Invalid audio session close");
          if (
            request.audio &&
            Buffer.from(request.audio.base64, "base64").length >
              44 + entry.audioInput!.maxDurationSeconds * 32000
          )
            throw new Error(
              "Audio recording exceeds contribution duration limit",
            );
          // Empty legacy fields express absence; operationId never masquerades as a real Run/session.
          const operation: ToolContext = {
            ...(context.projectId ? { projectId: context.projectId } : {}),
            ...(input.context.workspacePath
              ? { workspacePath: input.context.workspacePath }
              : {}),
            sessionId: context.sessionId ?? "",
            runId: "",
            signal: context.signal,
          };
          const invoke = () => handler(request, operation);
          const result = await (host.withCallPolicy
            ? host.withCallPolicy(
                { permissionBudget: entry.requiredPermissions, readOnly },
                invoke,
              )
            : invoke());
          context.signal.throwIfAborted();
          const output = composerOutputSchemas[input.operation].parse(result);
          if (input.operation === "execute" && Array.isArray(output)) {
            if (
              output.some((edit) => edit.type === "appendMessage") &&
              !entry.requiredPermissions.includes("yomni.history.write")
            )
              throw new Error(
                "Appending a conversation message requires yomni.history.write",
              );
            if (
              output.some(
                (edit) =>
                  edit.type === "configure" &&
                  edit.uiId !== entry.configurationUiId,
              )
            )
              throw new Error(
                "Configuration UI must belong to this contribution",
              );
          }
          if (
            input.operation === "resolve" &&
            output &&
            "consumedReferences" in output &&
            output.consumedReferences?.some(
              (reference) => reference.providerId !== entry.id,
            )
          )
            throw new Error(
              "Resolved context cannot consume another provider's references",
            );
          return output;
        },
      },
    },
  };
}
export function composerSourceContributions<T extends PluginContributions>(
  host: PluginContext,
  contributions: T,
): Omit<T, "composer"> {
  const { composer, ...rest } = contributions;
  if (!composer?.length) return rest;
  const id = `${host.pluginId}.composer-source`;
  if (rest.services?.[id]) throw new Error("Duplicate composer source service");
  return {
    ...rest,
    services: { ...rest.services, [id]: createComposerSource(host, composer) },
  };
}
