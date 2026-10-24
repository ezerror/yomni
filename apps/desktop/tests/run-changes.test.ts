import { expect, it, vi } from "vitest";
import { RunChangesRegistry } from "../../../packages/agent-host/src/run-changes-registry";
const signal = () => new AbortController().signal;
const context = () => ({
  projectId: "project",
  sessionId: "session",
  runId: "run",
  signal: signal(),
});
it("keeps optional provider failures out of the run and finalizes once", async () => {
  const registry = new RunChangesRegistry(() => true);
  registry.register(
    "broken",
    {
      begin: async () => {
        throw new Error("unavailable");
      },
    },
    signal(),
  );
  let finishes = 0;
  registry.register(
    "example",
    {
      begin: async () => ({
        finish: async () => {
          finishes++;
          return {
            panelId: "example.panel",
            resource: "run",
            files: [
              { path: "file.ts", status: "modified", added: 1, removed: 1 },
            ],
            added: 1,
            removed: 1,
          };
        },
      }),
    },
    signal(),
  );
  const capture = await registry.begin(context());
  expect((await capture.finish())[0]?.owner).toBe("example");
  expect(await capture.finish()).toEqual([]);
  expect(finishes).toBe(1);
  capture.dispose();
});

it("finalizes stopped runs with an independent live signal", async () => {
  const controller = new AbortController();
  const registry = new RunChangesRegistry(() => true);
  registry.register(
    "example",
    {
      begin: async () => ({
        finish: async (finalSignal) => {
          expect(finalSignal.aborted).toBe(false);
          return undefined;
        },
      }),
    },
    signal(),
  );
  const capture = await registry.begin({
    ...context(),
    signal: controller.signal,
  });
  controller.abort();
  expect(await capture.finish()).toEqual([]);
});

it("does not finalize a disabled provider and isolates disposal failures", async () => {
  let enabled = true,
    finishes = 0;
  const registry = new RunChangesRegistry(() => enabled);
  registry.register(
    "example",
    {
      begin: async () => ({
        finish: async () => {
          finishes++;
          return undefined;
        },
        dispose: () => {
          throw Error("dispose failed");
        },
      }),
    },
    signal(),
  );
  const capture = await registry.begin(context());
  enabled = false;
  expect(await capture.finish()).toEqual([]);
  expect(finishes).toBe(0);
  expect(() => capture.dispose()).not.toThrow();
});

it("disposes a late baseline after cancellation without retaining or finalizing it", async () => {
  const controller = new AbortController();
  const registry = new RunChangesRegistry(() => true);
  let resolve!: (capture: any) => void;
  const pending = new Promise<any>((accept) => {
    resolve = accept;
  });
  const dispose = vi.fn();
  const finish = vi.fn();
  registry.register("example", { begin: () => pending }, signal());
  const starting = registry.begin({ ...context(), signal: controller.signal });
  controller.abort();
  const capture = await starting;
  resolve({ dispose, finish });
  await Promise.resolve();
  await Promise.resolve();
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(await capture.finish()).toEqual([]);
  expect(finish).not.toHaveBeenCalled();
  capture.dispose();
});
