import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ModelAdapter } from "@yomni/contracts";
import {
  builtSource,
  createRunOwnerFixture,
} from "../../../tools/test-fixtures/run-owner";

interface UsageSnapshot {
  runs: number;
  sessions: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  models: { name: string; tokens: number; runs: number }[];
  profiles: { name: string; tokens: number; runs: number }[];
}

it("persists real run completion through Support observations and restores Usage statistics after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "yomni-run-usage-integration-"));
  let modelRequests = 0;
  const adapter: ModelAdapter = {
    async *stream(request) {
      request.signal.throwIfAborted();
      modelRequests++;
      yield { type: "text-delta", text: "Local usage fixture reply" };
      yield {
        type: "completed",
        usage: {
          inputTokens: 101,
          outputTokens: 17,
          cacheReadTokens: 31,
          cacheWriteTokens: 7,
          reasoningTokens: 5,
        },
      };
    },
  };
  const open = async () => {
    const fixture = await createRunOwnerFixture({
      root,
      noSupport: true,
      adapter,
      sources: [await builtSource("agent-support"), await builtSource("usage")],
    });
    expect(
      fixture.runtime
        .list()
        .filter((entry) => entry.state !== "active")
        .map((entry) => [entry.manifest.id, entry.state, entry.error]),
    ).toEqual([]);
    return fixture;
  };
  const snapshot = async (
    fixture: Awaited<ReturnType<typeof open>>,
  ): Promise<UsageSnapshot> =>
    (await fixture.runtime.settingsCommand(
      "yomni.usage",
      null,
      "yomni.usage.snapshot",
      {},
    )) as UsageSnapshot;
  let fixture: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fixture = await open();
    expect(await snapshot(fixture)).toMatchObject({ runs: 0, totalTokens: 0 });
    const conversation = await fixture.workflow.create(undefined);
    const resource = await fixture.resources.allocate();
    await fixture.workflow.setWorkspaceBinding(conversation.id, undefined, {
      resourceId: resource.id,
      path: resource.path,
    });
    const started = await fixture.client.start({
      sessionId: conversation.id,
      content: "Report local fixture usage",
      selection: fixture.selection,
    });
    await expect
      .poll(
        async () => (await fixture!.workflow.get(conversation.id))?.run?.status,
      )
      .toBe("completed");
    await expect.poll(async () => (await snapshot(fixture!)).runs).toBe(1);
    const expected = {
      runs: 1,
      sessions: 1,
      totalTokens: 118,
      inputTokens: 101,
      outputTokens: 17,
      cacheReadTokens: 31,
      cacheWriteTokens: 7,
      reasoningTokens: 5,
      models: [{ name: "example", tokens: 118, runs: 1 }],
      profiles: [{ name: "Example model", tokens: 118, runs: 1 }],
    };
    expect(await snapshot(fixture)).toMatchObject(expected);
    const saved = JSON.parse(
      await readFile(join(root, "yomni.usage", "usage.json"), "utf8"),
    );
    expect(saved.records).toHaveLength(1);
    expect(saved.records[0]).toMatchObject({
      sessionId: conversation.id,
      runId: started.runId,
      model: "example",
      profileId: fixture.selection.profileId,
      inputTokens: 101,
      outputTokens: 17,
      cacheReadTokens: 31,
      cacheWriteTokens: 7,
      reasoningTokens: 5,
    });
    expect(saved.records[0].projectId).toBeUndefined();
    expect(modelRequests).toBe(1);

    await fixture.close();
    fixture = undefined;
    fixture = await open();
    expect(await snapshot(fixture)).toMatchObject(expected);
    expect((await fixture.workflow.get(conversation.id))?.run?.runId).toBe(
      started.runId,
    );
    expect(modelRequests).toBe(1);
  } finally {
    await fixture?.close();
    await rm(root, { recursive: true, force: true });
  }
});
