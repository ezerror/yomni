import { z } from "zod";
import type {
  PluginConfigField,
  PluginConfigValues,
} from "@modera/contracts";

export const configSchema = z
  .record(
    z
      .string()
      .regex(/^[a-z][a-zA-Z0-9]{0,63}$/)
      .refine((k) => !["constructor", "prototype"].includes(k)),
    z
      .object({
        type: z.enum(["string", "boolean", "number", "enum"]),
        title: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
        locales: z
          .record(
            z.string().max(30),
            z
              .object({
                title: z.string().max(200).optional(),
                description: z.string().max(2000).optional(),
              })
              .strict(),
          )
          .optional(),
        default: z.union([
          z.string().max(4000),
          z.number().finite(),
          z.boolean(),
        ]),
        required: z.boolean().optional(),
        minimum: z.number().finite().optional(),
        maximum: z.number().finite().optional(),
        maxLength: z.number().int().min(1).max(4000).optional(),
        options: z.array(z.string().min(1).max(200)).min(1).max(30).optional(),
      })
      .strict(),
  )
  .refine((fields) => Object.keys(fields).length <= 40)
  .superRefine((fields, ctx) => {
    try {
      for (const field of Object.values(fields)) {
        if (field.type === "enum" && !field.options?.length)
          throw new Error("Enum needs options");
        if ((field.minimum ?? -Infinity) > (field.maximum ?? Infinity))
          throw new Error("Invalid range");
      }
      validateConfig(
        fields as Readonly<Record<string, PluginConfigField>>,
        Object.fromEntries(
          Object.entries(fields).map(([key, field]) => [key, field.default]),
        ),
      );
    } catch (error) {
      ctx.addIssue({ code: "custom", message: String(error) });
    }
  });

/** Shared field semantics for imported manifests, persisted data and IPC writes. */
export function validateConfig(
  fields: Readonly<Record<string, PluginConfigField>>,
  input: unknown,
): PluginConfigValues {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid configuration");
  const result: PluginConfigValues = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(fields, key)) throw new Error(`Unknown setting: ${key}`);
    const field = fields[key]!;
    const type = field.type === "enum" ? "string" : field.type;
    if (typeof value !== type) throw new Error(`Invalid setting type: ${key}`);
    if (
      typeof value === "string" &&
      (value.length > (field.maxLength ?? 4000) ||
        (field.required && !value.trim()) ||
        (field.type === "enum" && !field.options?.includes(value)))
    )
      throw new Error(`Invalid setting: ${key}`);
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) ||
        value < (field.minimum ?? -Infinity) ||
        value > (field.maximum ?? Infinity))
    )
      throw new Error(`Setting outside range: ${key}`);
    result[key] = value as string | number | boolean;
  }
  return result;
}
