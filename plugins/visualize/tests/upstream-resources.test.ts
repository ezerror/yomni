import { createHash } from "node:crypto";
import { readFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AgentContributions } from "../../../packages/agent-host/src/agent-contributions";
import { ToolRegistry } from "../../../packages/agent-host/src/tool-registry";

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
    if (path.startsWith("skills/visualize/") && !path.endsWith("SKILL.md"))
      expect(await readFile(join(root, path)), path).toEqual(original);
  }
  expect(
    await readFile(join(root, "skills/visualize/assets/tweak.js")),
  ).toEqual(
    await readFile(join(root, "upstream/codex-visualize/assets/tweak.js")),
  );
});

it("exposes live skill resource roots instead of losing them behind portable metadata", () => {
  const tools = new ToolRegistry();
  const agent = new AgentContributions(
    tools,
    () => true,
    () => true,
    () => {},
  );
  const definition = {
    id: "pal.visualize",
    invocationId: "visualize",
    name: "visualize",
    description: "Visualize",
  };
  const skillRoot = join(root, "skills/visualize");
  const unregister = agent.skills.register("pal.visualize", {
    ...definition,
    rootPath: skillRoot,
    read: async () => "instructions",
  });
  try {
    const entry = {
      source: { manifest: { id: "pal.visualize", skills: [definition] } },
    };
    const metadata = agent.metadata(
      entry as Parameters<typeof agent.metadata>[0],
    );
    expect(metadata.skills[0]?.rootPath).toBe(skillRoot);
    unregister();
    expect(
      agent.metadata(entry as Parameters<typeof agent.metadata>[0]).skills,
    ).toEqual([definition]);
  } finally {
    unregister();
  }
});

it("accepts installation-owned skill resources but rejects outside roots and symlink escapes", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "pal-skill-root-"));
  const installed = join(temporary, "plugin"),
    inside = join(installed, "skills/visualize"),
    outside = join(temporary, "outside");
  await mkdir(inside, { recursive: true });
  await mkdir(outside);
  await symlink(outside, join(installed, "escape"), "junction");
  try {
    for (const path of [inside, outside, join(installed, "escape")]) {
      const tools = new ToolRegistry();
      const agent = new AgentContributions(
        tools,
        () => true,
        () => true,
        () => {},
      );
      const definition = {
        id: "pal.visualize",
        invocationId: "visualize",
        name: "visualize",
        description: "Visualize",
      };
      const entry = {
        source: {
          resourcePath: installed,
          manifest: {
            id: "pal.visualize",
            skills: [definition],
            permissions: [],
          },
        },
        controller: new AbortController(),
        disposers: [],
        calls: new Set(),
        state: "active",
      };
      const run = () =>
        agent.activate(entry as Parameters<typeof agent.activate>[0], {
          skills: [
            { ...definition, rootPath: path, read: async () => "instructions" },
          ],
        });
      if (path === inside) {
        expect(run).not.toThrow();
        expect(
          agent.metadata(entry as Parameters<typeof agent.metadata>[0])
            .skills[0]?.rootPath,
        ).toBe(inside);
      } else expect(run).toThrow("Activated skills differ");
      for (const dispose of entry.disposers as (() => void)[]) dispose();
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
