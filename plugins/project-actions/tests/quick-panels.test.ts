import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { quickPanels } from "../src/quick-panels";

test("project items survive restart, serialize edits and only stage into the original draft", async (t) => {
  const storagePath = await mkdtemp(join(tmpdir(), "quick-panels-"));
  t.after(() => rm(storagePath, { recursive: true, force: true }));
  const calls: unknown[] = [];
  const host = {
    storagePath,
    signal: new AbortController().signal,
    services: {
      draftEdits: {
        call: async (method: string, payload: unknown, scope: unknown) => {
          calls.push([method, payload, scope]);
          return { status: "staged" };
        },
      },
    },
  } as unknown as Parameters<typeof quickPanels>[0];
  const [clips, list] = quickPanels(host);
  const request = { locale: "en" } as Parameters<typeof list.render>[0];
  const owner = { projectId: "alpha", sessionId: "first" } as Parameters<
    typeof list.render
  >[1];
  const read = async (panel = list, context = owner) =>
    (await panel.render(request, context)).data as {
      items: { text: string; id: string; done: boolean }[];
    };
  await Promise.all(
    ["One", "Two"].map((value) =>
      list.act!({ id: "add", value }, owner, request),
    ),
  );
  const restored = await read(quickPanels(host)[1]);
  assert.deepEqual(
    restored.items.map((row) => row.text),
    ["Two", "One"],
  );
  assert.equal((await read(clips)).items.length, 0);
  assert.equal(
    (await read(list, { ...owner, projectId: "beta" })).items.length,
    0,
  );
  const id = restored.items[0].id;
  await list.act!({ id: "toggle", value: id }, owner, request);
  assert.equal((await read()).items[0].done, true);
  await list.act!({ id: "stage", value: id }, owner, request);
  assert.deepEqual(calls, [
    [
      "apply",
      { text: "Two" },
      { projectId: "alpha", sessionId: "first", signal: host.signal },
    ],
  ]);
  await assert.rejects(
    list.act!(
      { id: "stage", value: id },
      { ...owner, projectId: "beta" },
      request,
    ),
  );
  assert.equal(calls.length, 1);
});
