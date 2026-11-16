import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ServiceHandle } from "@yomni/plugin-sdk";
import { ReviewCommands } from "../src/commands/review";
import { WorkspaceChangeReview } from "../src/run-changes";
import { workspaceChangePath } from "../src/workspace-change-path";
import { pathToFileURL } from "node:url";

describe("recorded turn changes", () => {
  it("records all project paths and excludes every outside path regardless of plugin or extension", async () => {
    const storage = await mkdtemp(join(tmpdir(), "yomni-git-boundary-"));
    try {
      const workspace = join(storage, "workspace");
      const inside = [
        "app.html",
        "generated-images/00000000-0000-0000-0000-000000000000/image.png",
        "generated-images/00000000-0000-0000-0000-000000000000/metadata.json",
        ".yomni/visualizations/scene.html",
        ".yomni/settings.json",
      ];
      const outside = [
        join(storage, "artifact.html"),
        pathToFileURL(join(storage, "artifact.html")).href,
        "../outside.txt",
      ];
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      let barrier: object = {};
      const stream = (async function* () {
        for (const path of [...inside, ...outside])
          yield {
            type: "change",
            runId: "run",
            path,
            before: null,
            after: "new\n",
          };
        await ready;
        yield { type: "barrier", ...barrier };
      })();
      const service = {
        subscribe: () => stream,
        call: async (_method: string, input: object) => {
          barrier = input;
          release();
          return true;
        },
      } as unknown as ServiceHandle;
      const review = new WorkspaceChangeReview(storage);
      const signal = new AbortController().signal;
      const context = {
        projectId: "project",
        sessionId: "session",
        runId: "run",
        workspacePath: workspace,
        signal,
        lifetimeSignal: signal,
      };
      const summary = await review
        .beginEvents(context, service, () => {})
        .finish(signal);
      expect(summary?.files.map((file) => file.path)).toEqual(inside);
      const card = await new ReviewCommands(review).card({ runId: "run" }, {
        context,
      } as never);
      expect(card.files.map((file) => file.path)).toEqual(inside);
      expect(
        workspaceChangePath("ssh://other/work/file.html", "ssh://one/work"),
      ).toBeUndefined();
      expect(
        workspaceChangePath(
          pathToFileURL(join(storage, "local.html")).href,
          "ssh://one/work",
        ),
      ).toBeUndefined();
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  });
  it("merges tool writes without scanning the workspace", async () => {
    const storage = await mkdtemp(join(tmpdir(), "yomni-git-events-"));
    try {
      const queue: unknown[] = [];
      let wake: (() => void) | undefined;
      let closed = false;
      const push = (value: unknown) => {
        queue.push(value);
        wake?.();
      };
      const stream: AsyncIterableIterator<unknown> = {
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          while (!queue.length && !closed)
            await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
          return queue.length
            ? { done: false, value: queue.shift() }
            : { done: true, value: undefined };
        },
        async return() {
          closed = true;
          wake?.();
          return { done: true, value: undefined };
        },
      };
      const service = {
        subscribe: () => stream,
        call: async (_method: string, input: unknown) => {
          push({ type: "barrier", ...(input as object) });
          return true;
        },
      } as unknown as ServiceHandle;
      const review = new WorkspaceChangeReview(storage);
      const signal = new AbortController().signal;
      const context = {
        projectId: "project",
        sessionId: "session",
        runId: "run",
        workspacePath: join(storage, "missing-workspace"),
        signal,
        lifetimeSignal: signal,
      };
      let updates = 0;
      const capture = review.beginEvents(context, service, () => updates++);
      const preview = {
        type: "preview",
        runId: "run",
        toolCallId: "write-1",
        path: "a.ts",
        added: 4,
        removed: 0,
      };
      push(preview);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(review.activeReview("session")?.pending).toMatchObject([
        { path: "a.ts", added: 4, removed: 0 },
      ]);
      for (let index = 0; index < 100; index++) push({ ...preview });
      push({ ...preview, added: 5 });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(updates).toBe(2);
      expect(review.activeReview("session")?.pending).toMatchObject([
        { path: "a.ts", added: 5, removed: 0 },
      ]);
      push({
        type: "change",
        runId: "run",
        toolCallId: "write-1",
        path: "a.ts",
        before: "old\n",
        after: "middle\n",
      });
      push({
        type: "change",
        runId: "run",
        path: "a.ts",
        before: "middle\n",
        after: "final\n",
      });
      push({
        type: "change",
        runId: "run",
        path: "a.ts",
        before: "final\nexternal\n",
        after: "FINAL\nexternal\n",
      });
      const summary = await capture.finish(signal);
      expect(summary?.files).toHaveLength(1);
      expect(summary?.files[0]?.path).toBe("a.ts");
      expect(summary?.incomplete).toBe(true);
      expect(updates).toBeGreaterThan(0);
      const saved = await review.load(context, "run");
      expect(saved.pending).toEqual([]);
      expect(saved.files[0]).toMatchObject({
        before: "old\n",
        after: "final\n",
      });
    } finally {
      await rm(storage, { recursive: true, force: true });
    }
  });
});
