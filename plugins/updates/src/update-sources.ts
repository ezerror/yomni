import type { AppRelease } from "@yomni/contracts/updates";
import {
  APP_UPDATE_FEED,
  CNB_UPDATE_FEED,
  CNB_RELEASES,
  compareAppVersions,
  parseAppRelease,
  trustedUpdateUrl,
} from "./release";

export async function* responseChunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let finished = false;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) {
        finished = true;
        break;
      }
      yield item.value;
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const feeds = [APP_UPDATE_FEED, CNB_UPDATE_FEED];

export function sameInstaller(a: AppRelease, b: AppRelease) {
  return (
    a.version === b.version &&
    a.assets[0]!.sha256 === b.assets[0]!.sha256 &&
    a.assets[0]!.bytes === b.assets[0]!.bytes
  );
}

export class UpdateSources {
  constructor(private request: typeof fetch) {}

  private async response(
    feed: string,
    url: string,
    signal: AbortSignal,
    offset = 0,
  ) {
    for (let i = 0; i < 6; i++) {
      signal.throwIfAborted();
      trustedUpdateUrl(url, feed);
      const response = await this.request(url, {
        redirect: "manual",
        signal,
        headers: {
          "Cache-Control": "no-cache",
          ...(offset ? { Range: `bytes=${offset}-` } : {}),
        },
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new Error("Update redirect has no location");
        url = new URL(location, url).href;
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw Object.assign(
          new Error(`Update request failed: HTTP ${response.status}`),
          { status: response.status },
        );
      }
      return response;
    }
    throw new Error("Too many update redirects");
  }

  private async metadata(feed: string, signal: AbortSignal) {
    const response = await this.response(feed, feed, signal);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of responseChunks(response.body!)) {
      size += chunk.byteLength;
      if (size > 256000) throw new Error("Update metadata exceeds size limit");
      chunks.push(chunk);
    }
    return parseAppRelease(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  }

  async latest(parent?: AbortSignal) {
    const stop = new AbortController();
    const signal = AbortSignal.any([
      stop.signal,
      AbortSignal.timeout(20000),
      ...(parent ? [parent] : []),
    ]);
    const probes = feeds.map(async (feed) => {
      try {
        return { feed, release: await this.metadata(feed, signal) };
      } catch (error) {
        return { feed, error };
      }
    });
    // Give a slightly slower source time to report a newer version without
    // waiting for the full network timeout when one site is unreachable.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const first = await Promise.race(probes);
      const all = Promise.all(probes);
      const results = first.release
        ? await Promise.race([
            all,
            new Promise<[typeof first]>((resolve) => {
              timer = setTimeout(() => resolve([first]), 1200);
            }),
          ])
        : await all;
      parent?.throwIfAborted();
      let chosen = first.release
        ? { feed: first.feed, release: first.release }
        : undefined;
      for (const { feed, release } of results) {
        if (!release) continue;
        if (
          chosen &&
          chosen.release.version === release.version &&
          !sameInstaller(chosen.release, release)
        )
          throw new Error("Update sources disagree on the installer");
        if (
          !chosen ||
          compareAppVersions(release.version, chosen.release.version) > 0
        )
          chosen = { feed, release };
      }
      if (!chosen) {
        const failure = results.find(
          (result) =>
            (result.error as { status?: number } | undefined)?.status !== 404,
        );
        throw (failure ?? first).error;
      }
      return {
        release: chosen.release,
        sources: [chosen.feed, ...feeds.filter((feed) => feed !== chosen.feed)],
      };
    } finally {
      clearTimeout(timer);
      stop.abort();
    }
  }

  async installer(
    feed: string,
    release: AppRelease,
    offset: number,
    signal: AbortSignal,
  ) {
    const asset = release.assets[0]!;
    const url =
      feed === CNB_UPDATE_FEED
        ? `${CNB_RELEASES}/download/v${release.version}/${asset.filename}`
        : asset.url;
    const response = await this.response(feed, url, signal, offset);
    if (response.status === 200) return { body: response.body!, append: false };
    if (
      response.status === 206 &&
      offset > 0 &&
      response.headers.get("Content-Range") ===
        `bytes ${offset}-${asset.bytes - 1}/${asset.bytes}`
    )
      return { body: response.body!, append: true };
    await response.body?.cancel();
    throw Object.assign(new Error("Unexpected update download range"), {
      status: 416,
    });
  }
}
