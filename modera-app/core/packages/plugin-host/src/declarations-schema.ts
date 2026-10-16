import { z } from "zod";
const id = z.string().regex(/^[a-z][a-z0-9.-]{0,119}$/);
const ref = z.object({ id, version: z.number().int().positive() }).strict();
export const declarationsSchema = z
  .object({
    provides: z
      .object({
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
                description: z.string().max(1000).optional(),
              })
              .strict(),
          )
          .max(20)
          .optional(),
      })
      .strict()
      .optional(),
    consumes: z
      .object({
        host: z
          .array(
            z
              .object({
                id: z.enum([
                  "pal.toast",
                  "pal.message",
                  "pal.dialog",
                  "pal.picker",
                  "pal.notification",
                  "pal.tasks",
                ]),
                reason: z.string().min(1).max(1000),
              })
              .strict(),
          )
          .max(5)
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
