import { describe, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { VisualizationStore } from "../src/store";
import { visualizationDirective, visualizationParts } from "../src/reference";
import { visualizationDocument } from "../src/runtime";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-artifact-store-"));
  const storage = join(root, "plugin/artifacts");
  const scope = (sessionId = "one", projectId = "p") => {
    const artifactPath = join(storage, "2026/10/27", sessionId);
    return {
      projectId,
      sessionId,
      artifactPath,
      sourceRoot: join(artifactPath, "sources"),
    };
  };
  const source = async (
    session = "one",
    name = "run/seasons.html",
    html = "<p>Spring</p>",
  ) => {
    const path = join(scope(session).sourceRoot, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, html);
    return pathToFileURL(path).href;
  };
  return { root, storage, scope, source };
}

describe("external conversation artifact revisions", () => {
  it("keeps same-name sources separate and preserves immutable versions and state", async () => {
    const f = await fixture();
    try {
      const store = new VisualizationStore(f.storage);
      const path = await f.source();
      const first = await store.publish(f.scope(), { path });
      expect(first.path).toContain(join("2026/10/27/one/snapshots"));
      const concurrent = await Promise.all(
        Array.from({ length: 6 }, () => store.publish(f.scope(), { path })),
      );
      expect(concurrent.every((copy) => copy.path === first.path)).toBe(true);
      await store.saveState(f.scope(), first.path, {
        modelContent: { day: 1 },
      });
      await f.source("one", "run/seasons.html", "<p>Summer</p>");
      const second = await store.publish(f.scope(), { path });
      expect(second.path).not.toBe(first.path);
      expect((await store.read(f.scope(), first.path)).html).toBe(
        "<p>Spring</p>",
      );
      expect((await store.read(f.scope(), first.path)).state).toEqual({
        modelContent: { day: 1 },
      });
      expect(second.state).toBeNull();
      const other = await store.publish(f.scope("two"), {
        path: await f.source("two"),
      });
      expect(other.path).not.toBe(first.path);
      await expect(store.read(f.scope("two"), first.path)).rejects.toThrow(
        "another conversation",
      );
      await expect(
        store.read(f.scope("one", "foreign-project"), first.path),
      ).rejects.toThrow("modified");
      await expect(
        store.saveState(f.scope(), first.path, "x".repeat(16384)),
      ).rejects.toThrow("16 KiB");
      await writeFile(second.path, "tampered");
      await expect(store.read(f.scope(), second.path)).rejects.toThrow(
        "modified",
      );
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("rejects project sources, other conversations, snapshot sources, links and old layouts", async () => {
    const f = await fixture();
    try {
      const store = new VisualizationStore(f.storage);
      const path = await f.source();
      const snapshot = await store.publish(f.scope(), { path });
      await writeFile(join(f.root, "project.html"), "<p>Project</p>");
      await expect(
        store.source(f.scope(), join(f.root, "project.html")),
      ).rejects.toThrow();
      await expect(store.source(f.scope(), snapshot.path)).rejects.toThrow();
      await expect(
        store.source(f.scope(), await f.source("two")),
      ).rejects.toThrow();
      const outside = join(f.root, "outside");
      await mkdir(outside);
      await writeFile(join(outside, "linked.html"), "<p>Outside</p>");
      const link = join(f.scope().sourceRoot, "linked");
      await symlink(
        outside,
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
      await expect(
        store.source(f.scope(), join(link, "linked.html")),
      ).rejects.toThrow("UNSAFE");
      await expect(
        store.read(
          f.scope(),
          join(
            f.root,
            "visualizations",
            "a".repeat(64),
            "b".repeat(64) + ".html",
          ),
        ),
      ).rejects.toThrow("another conversation");
      const large = await f.source(
        "one",
        "large.html",
        "a".repeat(1024 * 1024 + 1),
      );
      await expect(store.publish(f.scope(), { path: large })).rejects.toThrow(
        "1 MiB",
      );
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("copies verified inherited snapshots and state independently, including nested branches and restart", async () => {
    const f = await fixture();
    try {
      const store = new VisualizationStore(f.storage, async (scope) =>
        scope.sessionId === "branch" ? ["one"] : [],
      );
      const original = await store.publish(f.scope(), {
        path: await f.source(),
      });
      await store.saveState(f.scope(), original.path, { day: 1 });
      const copies = await Promise.all(
        Array.from({ length: 6 }, () =>
          store.read(f.scope("branch"), original.path),
        ),
      );
      expect(new Set(copies.map((copy) => copy.path)).size).toBe(1);
      expect(copies[0]!.path).not.toBe(original.path);
      await store.saveState(f.scope("branch"), original.path, { day: 2 });
      expect((await store.read(f.scope(), original.path)).state).toEqual({
        day: 1,
      });
      const restarted = new VisualizationStore(f.storage, async () => []);
      expect(
        (await restarted.read(f.scope("branch"), original.path)).state,
      ).toEqual({ day: 2 });
      await expect(
        restarted.read(f.scope("unrelated"), original.path),
      ).rejects.toThrow("another conversation");
      const nested = new VisualizationStore(f.storage, async () => [
        "branch",
        "one",
      ]);
      expect(
        (await nested.read(f.scope("grandchild"), original.path)).state,
      ).toEqual({ day: 2 });
      expect(await readFile(original.path, "utf8")).toBe("<p>Spring</p>");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
});
it("parses complete standalone references and escapes bootstrap state", () => {
  const directive = visualizationDirective({ path: "C:/artifacts/scene.html" });
  expect(visualizationParts(directive)).toEqual([
    { reference: { path: "C:/artifacts/scene.html" } },
  ]);
  expect(visualizationParts(`\`\`\`\n${directive}\n\`\`\``)).toEqual([
    { text: `\`\`\`\n${directive}\n\`\`\`` },
  ]);
  expect(
    visualizationDocument("<p>Scene</p>", "channel", {
      modelContent: "</script>",
    }),
  ).toContain("\\u003c/script>");
});
