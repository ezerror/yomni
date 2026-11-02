import { expect, it, vi } from "vitest";
import { StorageUsageService } from "../src/storage-usage";
import type { NativeStorageUsage } from "@anypal/contracts/storage-usage";
it("shares one in-flight scan across reads and refreshes, then publishes the owner aggregation", async () => {
  let complete!: (value: NativeStorageUsage) => void;
  const scan = vi.fn(
    () =>
      new Promise<NativeStorageUsage>((resolve) => {
        complete = resolve;
      }),
  );
  const service = new StorageUsageService(scan, new AbortController().signal),
    changed = vi.fn();
  service.subscribe(changed);
  expect(service.read().status).toBe("scanning");
  service.refresh();
  service.read();
  expect(scan).toHaveBeenCalledTimes(1);
  complete({
    totalBytes: 15,
    measuredAt: 123,
    buckets: [
      { kind: "plugin", id: "example.a", owner: "example.a", bytes: 5 },
      { kind: "plugin", id: "example.b", owner: "example.b", bytes: 7 },
      { kind: "native", id: "application", bytes: 3 },
    ],
  });
  await service.flush();
  expect(service.read()).toEqual({
    status: "ready",
    usage: {
      totalBytes: 15,
      measuredAt: 123,
      categories: [
        { category: "plugins", bytes: 12 },
        { category: "other", bytes: 3 },
      ],
    },
  });
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "ready" }),
  );
});
