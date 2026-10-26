import { z } from "zod";

const name = z.string().trim().min(1).max(200);
const locales = z.record(
  z.string(),
  z
    .object({
      name: z.string().max(200).optional(),
      title: z.string().max(200).optional(),
      description: z.string().max(6000).optional(),
    })
    .strict(),
);
const mcp = z
  .object({
    transport: z.enum(["http", "sse", "stdio"]).optional(),
    url: z.string().url().max(4000).optional(),
    command: name.optional(),
    args: z.array(z.string()).max(100).optional(),
    env: z.record(z.string()).optional(),
    headers: z.record(z.string()).optional(),
    cwd: z.string().max(4000).optional(),
    oauth: z
      .object({
        clientId: name.optional(),
        scopes: z.array(name).optional(),
        callbackPort: z.number().int().min(1).max(65535).optional(),
      })
      .strict()
      .optional(),
    startupTimeoutMs: z.number().int().positive().max(2147483647).optional(),
    toolTimeoutMs: z.number().int().positive().max(2147483647).optional(),
  })
  .strict();

export const connectorDefinitionSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
    name,
    description: z.string().max(6000),
    locales: locales.optional(),
    category: name.optional(),
    icon: z.string().max(300000).optional(),
    docsUrl: z.string().url().optional(),
    fields: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
            title: name,
            description: z.string().max(6000).optional(),
            locales: locales.optional(),
            secret: z.boolean().optional(),
            required: z.boolean().optional(),
            target: z
              .object({
                type: z.enum(["header", "env", "query", "url"]),
                name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,199}$/),
                prefix: z
                  .string()
                  .max(200)
                  .regex(/^[^\r\n\x00]*$/)
                  .optional(),
              })
              .strict(),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    connection: z.discriminatedUnion("type", [
      z.object({ type: z.literal("mcp"), config: mcp }).strict(),
      z
        .object({
          type: z.literal("native"),
          toolIds: z
            .array(z.string().regex(/^[a-zA-Z0-9_]{1,64}$/))
            .min(1)
            .max(100),
        })
        .strict(),
    ]),
  })
  .strict()
  .superRefine((definition, ctx) => {
    const fields = definition.fields ?? [];
    if (new Set(fields.map((field) => field.id)).size !== fields.length)
      ctx.addIssue({ code: "custom", message: "Duplicate connector field" });
    if (definition.connection.type === "native") {
      if (fields.length)
        ctx.addIssue({
          code: "custom",
          message: "Native tool groups do not accept credentials",
        });
      return;
    }
    const config = definition.connection.config;
    const stdio =
      config.transport === "stdio" || (!config.transport && !!config.command);
    if (
      stdio
        ? !config.command || !!config.url || !!config.headers || !!config.oauth
        : !config.url ||
          !!config.command ||
          !!config.args ||
          !!config.env ||
          !!config.cwd
    )
      ctx.addIssue({
        code: "custom",
        message: "Invalid connector transport configuration",
      });
    if (
      fields.some((field) =>
        stdio ? field.target.type !== "env" : field.target.type === "env",
      )
    )
      ctx.addIssue({
        code: "custom",
        message: "Connector field target does not match transport",
      });
    if (
      config.oauth &&
      (fields.some(
        (field) =>
          field.target.type === "header" &&
          field.target.name.toLowerCase() === "authorization",
      ) ||
        Object.keys(config.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ))
    )
      ctx.addIssue({
        code: "custom",
        message: "Choose OAuth or an Authorization field",
      });
  });
