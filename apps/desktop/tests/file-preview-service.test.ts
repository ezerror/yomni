import { expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilePreviewService } from "../src/main/plugins/files/file-preview-service";

it("keeps live preview URLs beyond former count/time limits and admits concurrent reads until owner cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "file-preview-lifetime-"));
  const service = new FilePreviewService();
  const owner = new AbortController();
  let release = () => {};
  let barrier = Promise.resolve();
  const path = join(root, "image.png");
  const authorize = vi.fn(async () => {
    await barrier;
    return path;
  });
  const requests: Promise<Response>[] = [];
  try {
    await writeFile(path, "preview");
    const previews = [];
    for (let index = 0; index < 130; index++)
      previews.push(await service.create(path, owner.signal, authorize));
    expect((await fetch(previews[0]!.url, { method: "HEAD" })).status).toBe(
      200,
    );
    const realNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(realNow + 31 * 60_000);
    try {
      expect((await fetch(previews[129]!.url, { method: "HEAD" })).status).toBe(
        200,
      );
    } finally {
      clock.mockRestore();
    }
    authorize.mockClear();
    barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    for (let index = 0; index < 48; index++)
      requests.push(fetch(previews[129]!.url, { method: "HEAD" }));
    await vi.waitFor(() => expect(authorize).toHaveBeenCalledTimes(48));
    release();
    expect(
      (await Promise.all(requests)).map((response) => response.status),
    ).toEqual(Array(48).fill(200));
    owner.abort();
    expect((await fetch(previews[0]!.url, { method: "HEAD" })).status).toBe(
      404,
    );
  } finally {
    release();
    await Promise.allSettled(requests);
    owner.abort();
    service.close();
    await rm(root, { recursive: true, force: true });
  }
});
