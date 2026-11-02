import { z } from "zod";
export const profileId = z.string().uuid();
export const profileInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    host: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((value) => !/[\s\0/\\]/.test(value) && !value.startsWith("-")),
    port: z.number().int().min(1).max(65535),
    username: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .refine((value) => !/[\s\0]/.test(value)),
    authMethod: z.enum(["password", "privateKey", "agent"]),
    privateKeyPath: z.string().max(4096).optional(),
    secret: z.string().max(8192).optional(),
    saveSecret: z.boolean().optional(),
    jumpHost: z.string().trim().max(255).optional(),
    jumpProfileId: profileId.optional(),
    forwardAgent: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.authMethod === "privateKey" && !value.privateKeyPath?.trim())
      context.addIssue({
        code: "custom",
        message: "Choose a private key file",
        path: ["privateKeyPath"],
      });
  });
