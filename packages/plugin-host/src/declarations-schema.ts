import { z } from "zod";
const id = z.string().regex(/^[a-z][a-z0-9.-]{0,119}$/);
const ref = z.object({ id, version: z.number().int().positive() }).strict();
export const capabilitySchema = ref
  .extend({
    title: z.string().min(1).max(120),
    inputSchema: z.record(z.unknown()),
    approval: z
      .object({
        fields: z
          .array(
            z
              .object({
                key: z.string().min(1).max(120),
                label: z.string().min(1).max(120),
                format: z.enum(["text", "workspace-path"]).optional(),
              })
              .strict(),
          )
          .max(8),
      })
      .strict()
      .optional(),
    locales: z
      .record(
        z
          .object({
            title: z.string().min(1).max(120).optional(),
            labels: z.record(z.string().max(120)).optional(),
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
    title: z.string().min(1).max(120),
    command: id,
  })
  .strict();
const accessLabelSchema = z
  .object({
    id,
    title: z.string().min(1).max(120),
    locales: z
      .record(
        z.object({ title: z.string().min(1).max(120).optional() }).strict(),
      )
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
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    locales: z
      .record(
        z
          .object({
            title: z.string().min(1).max(120).optional(),
            description: z.string().min(1).max(1000).optional(),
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
          operation: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,63}$/),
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
        access: z.array(accessDefinitionSchema).max(100).optional(),
        capabilities: z.array(capabilitySchema).max(30).optional(),
        providers: z.array(providerSchema).max(30).optional(),
        permissions: z
          .array(
            z
              .object({
                id,
                title: z.string().min(1).max(120),
                description: z.string().max(1000),
                scope: z.enum(["project", "global"]),
              })
              .strict(),
          )
          .max(30)
          .optional(),
        commands: z
          .array(
            z
              .object({
                id,
                title: z.string().min(1).max(120),
                visibility: z.enum(["public", "private"]).optional(),
                requiredPermissions: z.array(id),
                readOnly: z.boolean().optional(),
                accountMenu: z
                  .object({
                    title: z.string().min(1).max(120),
                    locales: z
                      .record(
                        z
                          .object({
                            title: z.string().min(1).max(120).optional(),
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
          .max(30)
          .optional(),
        slots: z
          .array(
            z
              .object({ id, version: z.number().int().positive(), kind: ref })
              .strict(),
          )
          .max(32)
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
          .max(32)
          .optional(),
        ui: z
          .array(
            z
              .object({
                id,
                slot: z.string().min(1).max(120),
                messagePresentation: z.boolean().optional(),
                contentDirective: z
                  .string()
                  .regex(/^[a-z][a-z0-9-]{0,50}$/)
                  .optional(),
                sandboxDocuments: z.boolean().optional(),
                description: z.string().max(1000).optional(),
              })
              .strict()
              .refine(
                (entry) =>
                  !entry.messagePresentation || entry.slot === "pal.ui.panel",
                "Message presentation requires a panel UI declaration",
              ),
          )
          .max(20)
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
                reason: z.string().min(1).max(1000),
                optional: z.boolean().optional(),
              })
              .strict(),
          )
          .max(100)
          .optional(),
        capabilities: z
          .array(ref.extend({ reason: z.string().min(1).max(1000) }).strict())
          .max(100)
          .optional(),
        commands: z
          .array(
            z
              .object({
                id,
                reason: z.string().min(1).max(1000),
                optional: z.boolean().optional(),
              })
              .strict(),
          )
          .max(100)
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
          .max(100)
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
