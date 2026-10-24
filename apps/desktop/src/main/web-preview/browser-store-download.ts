import { mkdir, rename, rm } from "node:fs/promises";
import type { Session } from "electron";
import { dirname } from "node:path";

/** Stage upstream downloads separately; the host still approves before loading. */
export async function downloadStoreExtension(
  id: string,
  target: string,
  session: Pick<Session, "fetch">,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const staging = `${target}.store`;
  await mkdir(dirname(target), { recursive: true });
  try {
    const { downloadExtension } = await import("electron-chrome-web-store");
    // The pinned upstream patch accepts a request function so downloads keep
    // the owning browser session's proxy and cancellation behavior.
    const unpacked = await downloadExtension(id, staging, {
      fetch: (url, init) =>
        session.fetch(url instanceof URL ? url.href : url, {
          ...init,
          signal: AbortSignal.any([
            AbortSignal.timeout(60000),
            ...(signal ? [signal] : []),
          ]),
        }),
    });
    signal?.throwIfAborted();
    await rename(unpacked, target);
  } finally {
    await rm(staging, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  }
}
