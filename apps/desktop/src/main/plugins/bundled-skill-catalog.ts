import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { localSkillSource } from "./local-skill-source";

const catalogSchema = z
  .object({
    skills: z.array(
      z
        .object({
          id: z.string().min(1),
          path: z
            .string()
            .min(1)
            .refine(
              (value) =>
                !isAbsolute(value) && !value.split(/[\\/]/).includes(".."),
              "Bundled skill paths must be relative to the skills directory",
            ),
        })
        .strict(),
    ),
  })
  .strict();

/** Resource metadata is shared by development, packaging and runtime discovery. */
export async function readBundledSkillCatalog(directory: string) {
  const { skills } = catalogSchema.parse(
    JSON.parse(await readFile(join(directory, "catalog.json"), "utf8")),
  );
  if (new Set(skills.map((skill) => skill.id)).size !== skills.length)
    throw new Error("Duplicate bundled skill identity");
  return skills;
}

export async function loadBundledSkills(directory: string) {
  return Promise.all(
    (await readBundledSkillCatalog(directory)).map((skill) =>
      localSkillSource(resolve(directory, skill.path), skill.id),
    ),
  );
}
