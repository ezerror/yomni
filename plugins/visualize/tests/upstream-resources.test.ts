import { createHash } from "node:crypto";
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createDirectorySkillResources } from "@yomni/plugin-sdk/skill-source";

const root = join(import.meta.dirname, "..");
it("preserves every upstream file with its original identity and all companion skill resources", async () => {
  const provenance = JSON.parse(
    await readFile(join(root, "upstream/manifest.json"), "utf8"),
  );
  expect(provenance.version).toBe("1.0.55");
  expect(Object.keys(provenance.files)).toHaveLength(17);
  for (const [path, digest] of Object.entries(provenance.files)) {
    const original = await readFile(
      join(root, "upstream/codex-visualize", path),
    );
    expect(createHash("sha256").update(original).digest("hex"), path).toBe(
      digest,
    );
    // Yomni's standalone exporter embeds the vendored runtime scripts.
    if (
      path.startsWith("skills/visualize/") &&
      !path.endsWith("SKILL.md") &&
      path !== "skills/visualize/scripts/render.py"
    )
      expect(await readFile(join(root, path)), path).toEqual(original);
  }
  expect(
    await readFile(join(root, "skills/visualize/assets/tweak.js")),
  ).toEqual(
    await readFile(join(root, "upstream/codex-visualize/assets/tweak.js")),
  );
});

it("reads companion skill resources through relative data pages", async () => {
  const resources = createDirectorySkillResources(
    join(root, "skills/visualize"),
  );
  expect((await resources.resources()).entries).toContainEqual({
    path: "assets/tweak.js",
    kind: "file",
  });
  const page = await resources.resource("assets/tweak.js", 0);
  expect(page.path).toBe("assets/tweak.js");
  expect(page.content).toBe(
    (
      await readFile(join(root, "skills/visualize/assets/tweak.js"), "utf8")
    ).slice(0, 16000),
  );
});

it("keeps installation-owned resource pages inside their selected skill directory", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "yomni-skill-root-"));
  const inside = join(temporary, "plugin"),
    outside = join(temporary, "outside");
  await mkdir(inside);
  await mkdir(outside);
  await writeFile(join(inside, "note.txt"), "inside");
  await writeFile(join(outside, "note.txt"), "outside");
  await symlink(outside, join(inside, "escape"), "junction");
  try {
    const resources = createDirectorySkillResources(inside);
    expect((await resources.resource("note.txt", 0)).content).toBe("inside");
    await expect(resources.resource("../outside/note.txt", 0)).rejects.toThrow(
      "relative resource path",
    );
    await expect(resources.resource("escape/note.txt", 0)).rejects.toThrow(
      "escapes its root",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
