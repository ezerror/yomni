import { PLUGIN_UI_POSITIONS } from "@yomni/contracts";
import { z } from "zod";
const id = z.string().regex(/^[a-z][a-z0-9.-]*$/);
const ref = z.object({ id, version: z.number().int().positive() }).strict();
const presentationRole = z.custom<
  import("@yomni/contracts").PluginUiPresentation
>((role) => {
  if (typeof role !== "string") return false;
  return (
    role === "ui.inline" ||
    PLUGIN_UI_POSITIONS.some((position) => position === "yomni." + role)
  );
});
export const capabilitySchema = ref
  .extend({
    title: z.string().min(1),
    inputSchema: z.record(z.unknown()),
    approval: z
      .object({
        fields: z.array(
          z
            .object({
              key: z.string().min(1),
              label: z.string().min(1),
              format: z.enum(["text", "workspace-path"]).optional(),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
    locales: z
      .record(
        z
          .object({
            title: z.string().min(1).optional(),
            labels: z.record(z.string()).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export const providerSchema = z
  .object({
    id,
    capability: id,
    version: z.number().int().positive(),
    title: z.string().min(1),
    command: id,
  })
  .strict();
const accessLabelSchema = z
  .object({
    id,
    title: z.string().min(1),
    locales: z
      .record(z.object({ title: z.string().min(1).optional() }).strict())
      .optional(),
  })
  .strict();
const accessEffectSchema = z.enum([
  "read",
  "write",
  "observe",
  "external",
  "execute",
]);
const accessDefinitionSchema = z
  .object({
    id,
    title: z.string().min(1),
    description: z.string().min(1),
    locales: z
      .record(
        z
          .object({
            title: z.string().min(1).optional(),
            description: z.string().min(1).optional(),
          })
          .strict(),
      )
      .optional(),
    group: accessLabelSchema.optional(),
    tags: z.array(accessLabelSchema).optional(),
    effect: accessEffectSchema,
    effects: z.array(accessEffectSchema).min(1).optional(),
    scope: z.enum(["filesystem", "project", "conversation", "global"]),
    target: z.union([
      z.object({ kind: z.literal("permission"), id }).strict(),
      z.object({ kind: z.literal("command"), id }).strict(),
      z
        .object({
          kind: z.enum(["service-method", "service-event"]),
          contract: id,
          operation: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/),
        })
        .strict(),
    ]),
  })
  .strict()
  .refine((entry) => !entry.effects || entry.effects.includes(entry.effect), {
    path: ["effects"],
    message: "Effects must include the primary effect",
  });
export const declarationsSchema = z
  .object({
    provides: z
      .object({
        access: z.array(accessDefinitionSchema).optional(),
        capabilities: z.array(capabilitySchema).optional(),
        providers: z.array(providerSchema).optional(),
        permissions: z
          .array(
            z
              .object({
                id,
                title: z.string().min(1),
                description: z.string(),
                scope: z.enum(["project", "global"]),
              })
              .strict(),
          )
          .optional(),
        commands: z
          .array(
            z
              .object({
                id,
                title: z.string().min(1),
                visibility: z.enum(["public", "private"]).optional(),
                requiredPermissions: z.array(id),
                readOnly: z.boolean().optional(),
                accountMenu: z
                  .object({
                    title: z.string().min(1),
                    locales: z
                      .record(
                        z
                          .object({
                            title: z.string().min(1).optional(),
                          })
                          .strict(),
                      )
                      .optional(),
                  })
                  .strict()
                  .optional(),
                inputSchema: z.record(z.unknown()),
              })
              .strict(),
          )
          .optional(),
        slots: z
          .array(
            z
              .object({
                id,
                version: z.number().int().positive(),
                kind: ref,
                presentation: presentationRole.optional(),
                contributionAliases: z.array(id).optional(),
              })
              .strict(),
          )
          .optional(),
        kinds: z
          .array(
            z
              .object({
                id,
                version: z.number().int().positive(),
                mode: z.enum(["data", "ui"]).optional(),
                extends: z.array(ref).optional(),
                contextSchema: z.record(z.unknown()).optional(),
                contentSchema: z.record(z.unknown()).optional(),
              })
              .strict(),
          )
          .optional(),
        ui: z
          .array(
            z
              .object({
                id,
                slot: z.string().min(1),
                messagePresentation: z.boolean().optional(),
                contentDirective: z
                  .string()
                  .regex(/^[a-z][a-z0-9-]*$/)
                  .optional(),
                sandboxDocuments: z.boolean().optional(),
                description: z.string().optional(),
              })
              .strict()
              .refine(
                (entry) =>
                  !entry.messagePresentation || entry.slot === "yomni.ui.panel",
                "Message presentation requires a panel UI declaration",
              ),
          )
          .optional(),
      })
      .strict()
      .optional(),
    consumes: z
      .object({
        access: z
          .array(
            z
              .object({
                id,
                reason: z.string().min(1),
                optional: z.boolean().optional(),
              })
              .strict(),
          )
          .optional(),
        capabilities: z
          .array(ref.extend({ reason: z.string().min(1) }).strict())
          .optional(),
        commands: z
          .array(
            z
              .object({
                id,
                reason: z.string().min(1),
                optional: z.boolean().optional(),
              })
              .strict(),
          )
          .optional(),
        slots: z
          .array(
            z
              .object({
                id,
                target: z.union([
                  z
                    .object({ slot: id, version: z.number().int().positive() })
                    .strict(),
                  z
                    .object({ kind: id, version: z.number().int().positive() })
                    .strict(),
                ]),
                content: z.record(z.unknown()),
                commands: z.array(id).optional(),
              })
              .strict(),
          )
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
