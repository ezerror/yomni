import { expect, it, vi } from "vitest";
import { ServiceRegistry } from "../../../packages/plugin-host/src/service-registry";
import { runStateClient } from "../../../packages/plugin-sdk/src/run-state";
import { RUN_JOURNAL_WRITE } from "@anypal/contracts/run-state";
import type { PluginService, SessionEvent } from "@anypal/contracts";

function client(methods: PluginService["methods"]) {
  const registry = new ServiceRegistry(() => true);
  const dispose = registry.register("provider", {
    "provider.journal": { ...RUN_JOURNAL_WRITE, methods },
  });
  const handle = registry.handles(
    "consumer",
    { journal: RUN_JOURNAL_WRITE },
    undefined,
    { journal: { provider: "provider", service: "provider.journal" } },
  ).journal!;
  return {
    journal: runStateClient({
      query: handle,
      write: handle,
      journalQuery: handle,
      journalWrite: handle,
    }).journal,
    dispose,
  };
}

it("falls back to ordered appends for a substitutable v1 provider without batch support", async () => {
  const saved: unknown[] = [];
  const provider = client({
    append: {
      call: async (input) => {
        saved.push((input as { event: unknown }).event);
      },
    },
  });
  try {
    const events = [{ seq: 1 }, { seq: 2 }] as SessionEvent[];
    await provider.journal.appendBatch(events);
    expect(saved).toEqual(events);
  } finally {
    provider.dispose();
  }
});

it("preserves a batch provider's real failure instead of retrying it as individual appends", async () => {
  const append = vi.fn(async () => undefined);
  const failure = new Error("journal disk unavailable");
  const provider = client({
    append: { call: append },
    appendBatch: {
      call: async () => {
        throw failure;
      },
    },
  });
  try {
    await expect(
      provider.journal.appendBatch([{ seq: 1 }] as SessionEvent[]),
    ).rejects.toBe(failure);
    expect(append).not.toHaveBeenCalled();
  } finally {
    provider.dispose();
  }
});
