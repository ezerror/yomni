import { z } from "zod";

export const draftSourcesSchema = z.array(z.object({ source: z.string().min(1).max(400), depth: z.enum(["node", "full"]), excluded: z.boolean() }).strict()).max(16)
  .refine(sources => new Set(sources.map(source => source.source)).size === sources.length, "Duplicate draft source");
