import { z } from "zod";

export const projectAppearanceSchema = z
  .object({
    icon: z.string().min(1).max(64),
    color: z.string().min(1).max(40),
  })
  .strict();
