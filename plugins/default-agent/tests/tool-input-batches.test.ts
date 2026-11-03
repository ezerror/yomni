import { expect, it } from "vitest";
import type { ModelStreamEvent } from "@anypal/contracts";
import { toolInputBatches } from "../src/tool-input-batches";

const delta = (id: string, text: string, reset = false) => ({
  type: "tool-input-delta" as const,
  id,
  name: "write",
  delta: text,
  ...(reset ? { reset } : {}),
});

it("combines only consecutive fragments for one call and flushes at tool and recovery boundaries", async () => {
  const first = delta("a", '{"p');
  const second = delta("a", 'ath":');
  const other = delta("b", "{");
  const reset = delta("a", "", true);
  const preview = { ...delta("a", "{}"), preview: { path: "fixture" } };
  const call = {
    type: "tool-call" as const,
    id: "a",
    name: "write",
    input: { path: "fixture" },
  };
  const events = (async function* (): AsyncGenerator<ModelStreamEvent> {
    yield first;
    yield second;
    yield other;
    yield reset;
    yield preview;
    yield call;
    yield { type: "completed" };
  })();
  const result = [];
  for await (const event of toolInputBatches(
    events,
    new AbortController().signal,
  ))
    result.push(event);
  expect(result).toEqual([
    delta("a", first.delta + second.delta),
    other,
    reset,
    preview,
    call,
    { type: "completed" },
  ]);
  expect(result[4]).toBe(call);
});

it("publishes a pending preview while the provider is paused and keeps the next read", async () => {
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const events = (async function* (): AsyncGenerator<ModelStreamEvent> {
    yield delta("a", "first");
    await wait;
    yield delta("a", "second");
  })();
  const iterator = toolInputBatches(events, new AbortController().signal);
  try {
    expect(await iterator.next()).toMatchObject({ value: delta("a", "first") });
    resume();
    expect(await iterator.next()).toMatchObject({
      value: delta("a", "second"),
    });
    expect((await iterator.next()).done).toBe(true);
  } finally {
    resume();
    await iterator.return(undefined);
  }
});

it("delivers received fragments before propagating a provider stream error", async () => {
  const failure = new Error("Provider interrupted");
  const events = (async function* () {
    yield delta("a", "received");
    throw failure;
  })();
  const iterator = toolInputBatches(events, new AbortController().signal);
  expect(await iterator.next()).toMatchObject({
    value: delta("a", "received"),
  });
  await expect(iterator.next()).rejects.toBe(failure);
});
