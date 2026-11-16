import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { RunChangesContext } from "@yomni/plugin-sdk/agent";
import type { ServiceHandle } from "@yomni/plugin-sdk";
import { WorkspaceChangeReview } from "../src/run-changes";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
it("deletes saved turn reviews and unfinished writes while keeping other sessions and workspace files", async () => {
  const storage = await mkdtemp(join(tmpdir(), "yomni-review-cleanup-"));
  try {
    const removed = join(storage, "turn-changes", hash("deleted"));
    const retained = join(storage, "turn-changes", hash("retained"));
    await mkdir(removed, { recursive: true });
    await mkdir(retained, { recursive: true });
    for (const name of [
      "latest.json",
      `${hash("run")}.json`,
      `${hash("run")}.incomplete.tmp`,
    ])
      await writeFile(join(removed, name), "private review");
    await writeFile(join(retained, "latest.json"), "retained review");
    await writeFile(join(storage, "workspace.txt"), "user file");
    const review = new WorkspaceChangeReview(storage);
    const signal = new AbortController().signal;
    await review.deleteSession("deleted", signal);
    await review.deleteSession("deleted", signal);
    expect(await readdir(join(storage, "turn-changes"))).toEqual([
      hash("retained"),
    ]);
    expect(await readFile(join(retained, "latest.json"), "utf8")).toBe(
      "retained review",
    );
    expect(await readFile(join(storage, "workspace.txt"), "utf8")).toBe(
      "user file",
    );
    const restarted = new WorkspaceChangeReview(storage);
    await restarted.deleteSession("deleted", signal);
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});

it("does not save a capture that finishes after session deletion", async () => {
  const storage = await mkdtemp(join(tmpdir(), "yomni-review-pending-cleanup-"));
  try {
    let release!: () => void;
    const ready = new Promise<void>((done) => {
      release = done;
    });
    let barrier: object = {};
    const service = {
      subscribe: () =>
        (async function* () {
          yield {
            type: "change",
            runId: "run",
            path: "user.txt",
            before: null,
            after: "content",
          };
          await ready;
          yield { type: "barrier", ...barrier };
        })(),
      call: async (_method: string, input: object) => {
        barrier = input;
        release();
        return true;
      },
    } as unknown as ServiceHandle;
    const signal = new AbortController().signal;
    const context = {
      projectId: "p",
      sessionId: "deleted",
      runId: "run",
      workspacePath: storage,
      signal,
      lifetimeSignal: signal,
    } as RunChangesContext;
    const review = new WorkspaceChangeReview(storage);
    const capture = review.beginEvents(context, service, () => {});
    await review.deleteSession("deleted", signal);
    expect(await capture.finish(signal)).toBeUndefined();
    expect(await readdir(storage)).toEqual([]);
    expect(() => review.beginEvents(context, service, () => {})).toThrow(
      "deleted",
    );
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
});
