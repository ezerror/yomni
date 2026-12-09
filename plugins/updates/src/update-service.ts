import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { AppRelease, AppUpdateState } from "@yomni/contracts/updates";
import {
  APP_UPDATE_FEED,
  compareAppVersions,
  parseAppRelease,
  trustedUpdateUrl,
} from "./release";
async function* responseChunks(body: ReadableStream<Uint8Array>) {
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
export interface AppUpdateOptions {
  signal?: AbortSignal | undefined;
  currentVersion: string;
  directory: string;
  automatic: boolean;
  canInstall: boolean;
  request: typeof fetch;
  warnings?: ((release: AppRelease) => Promise<string[]>) | undefined;
  busy?: (() => Promise<boolean>) | undefined;
  install?:
    | ((
        installer: string,
        asset: AppRelease["assets"][number],
      ) => Promise<void>)
    | undefined;
}
export class AppUpdateService {
  private state: AppUpdateState;
  private listeners = new Set<(state: AppUpdateState) => void>();
  private checking?: Promise<AppUpdateState> | undefined;
  private downloading?: Promise<void> | undefined;
  private abort?: AbortController | undefined;
  private timer?: ReturnType<typeof setInterval> | undefined;
  private startup?: ReturnType<typeof setTimeout> | undefined;
  constructor(private options: AppUpdateOptions) {
    this.state = {
      phase: "idle",
      currentVersion: options.currentVersion,
      automatic: options.automatic,
      canInstall: options.canInstall,
      received: 0,
      total: 0,
      progress: 0,
      warnings: [],
    };
  }
  snapshot(): AppUpdateState {
    return structuredClone(this.state);
  }
  onChanged(listener: (state: AppUpdateState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(patch: Partial<AppUpdateState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.snapshot());
  }
  start() {
    if (!this.options.automatic || this.timer) return;
    this.startup = setTimeout(() => {
      void this.check(true);
    }, 15000);
    this.timer = setInterval(
      () => {
        void this.check(true);
      },
      4 * 60 * 60 * 1000,
    );
    this.startup.unref();
    this.timer.unref();
  }
  stop() {
    if (this.startup) clearTimeout(this.startup);
    if (this.timer) clearInterval(this.timer);
    this.abort?.abort();
  }
  async settled() {
    await Promise.allSettled([this.checking, this.downloading].filter(Boolean));
  }
  async close() {
    this.stop();
    await this.settled();
    this.listeners.clear();
  }
  private async response(url: string, signal: AbortSignal) {
    for (let i = 0; i < 6; i++) {
      trustedUpdateUrl(url);
      const response = await this.options.request(url, {
        redirect: "manual",
        signal: this.options.signal
          ? AbortSignal.any([signal, this.options.signal])
          : signal,
        headers: { "Cache-Control": "no-cache" },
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
        const error = new Error(
          `Update request failed: HTTP ${response.status}`,
        ) as Error & { status: number };
        error.status = response.status;
        throw error;
      }
      return response;
    }
    throw new Error("Too many update redirects");
  }
  private async latest(): Promise<AppRelease> {
    const response = await this.response(
      APP_UPDATE_FEED,
      AbortSignal.timeout(20000),
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of responseChunks(response.body!)) {
        size += chunk.byteLength;
        if (size > 256000)
          throw new Error("Update metadata exceeds size limit");
        chunks.push(chunk);
      }
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      throw error;
    }
    return parseAppRelease(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  }
  check(quiet = false): Promise<AppUpdateState> {
    if (this.checking) return this.checking;
    if (["downloading", "verifying", "installing"].includes(this.state.phase))
      return Promise.resolve(this.snapshot());
    const previous = this.snapshot();
    this.emit({ phase: "checking", error: undefined });
    this.checking = (async () => {
      try {
        const release = await this.latest();
        const newer =
          compareAppVersions(release.version, this.state.currentVersion) > 0;
        const sameReady =
          previous.phase === "ready" &&
          previous.release?.assets[0]?.sha256 === release.assets[0]?.sha256 &&
          previous.release?.version === release.version;
        this.emit({
          phase: newer ? (sameReady ? "ready" : "available") : "current",
          release: newer ? release : undefined,
          checkedAt: new Date().toISOString(),
          warnings: newer
            ? ((await this.options.warnings?.(release)) ?? [])
            : [],
          progress: sameReady ? 100 : 0,
          received: sameReady ? previous.received : 0,
          total: newer ? release.assets[0]!.bytes : 0,
        });
      } catch (error) {
        if ((error as { status?: number }).status === 404) {
          this.emit({
            phase: "current",
            release: undefined,
            error: undefined,
            warnings: [],
            received: 0,
            total: 0,
            progress: 0,
            checkedAt: new Date().toISOString(),
          });
          return this.snapshot();
        }
        this.emit(
          quiet
            ? { ...previous }
            : {
                ...previous,
                phase: "error",
                error: error instanceof Error ? error.message : String(error),
              },
        );
      }
      return this.snapshot();
    })().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }
  private file(asset: AppRelease["assets"][number]) {
    return join(this.options.directory, `${asset.sha256}-${asset.filename}`);
  }
  private async verify(file: string, asset: AppRelease["assets"][number]) {
    if ((await stat(file)).size !== asset.bytes)
      throw new Error("Update installer size mismatch");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    if (hash.digest("hex") !== asset.sha256)
      throw new Error("Update installer checksum mismatch");
  }
  async initialize() {
    try {
      const release = parseAppRelease(
        JSON.parse(
          await readFile(join(this.options.directory, "ready.json"), "utf8"),
        ),
      );
      if (compareAppVersions(release.version, this.state.currentVersion) > 0) {
        const asset = release.assets[0]!;
        await this.verify(this.file(asset), asset);
        this.emit({
          phase: "ready",
          release,
          received: asset.bytes,
          total: asset.bytes,
          progress: 100,
          warnings: (await this.options.warnings?.(release)) ?? [],
        });
      }
    } catch {} // An interrupted or obsolete download is never treated as installable.
    try {
      const result = JSON.parse(
        (
          await readFile(
            join(this.options.directory, "install-result.json"),
            "utf8",
          )
        ).replace(/^\uFEFF/, ""),
      );
      const order = compareAppVersions(
        String(result.version),
        this.state.currentVersion,
      );
      if (result.success === true && order === 0)
        this.emit({ installedUpdate: true });
      if (result.success === false && order > 0)
        this.emit({
          error:
            typeof result.error === "string"
              ? result.error.slice(0, 2000)
              : "Previous update installation failed",
        });
    } catch {}
  }
  async download(): Promise<void> {
    if (this.downloading) return;
    if (
      !this.state.release ||
      ["ready", "installing"].includes(this.state.phase)
    )
      return;
    if (this.checking) throw new Error("Wait for the update check to finish");
    const release = this.state.release;
    this.abort = new AbortController();
    this.emit({
      phase: "downloading",
      received: 0,
      progress: 0,
      error: undefined,
    });
    this.downloading = this.transfer(release, this.abort.signal).finally(() => {
      this.downloading = undefined;
      this.abort = undefined;
    });
    void this.downloading;
  }
  private async transfer(release: AppRelease, signal: AbortSignal) {
    const asset = release.assets[0]!,
      destination = this.file(asset),
      partial = destination + ".part";
    try {
      const latest = await this.latest();
      if (
        latest.version !== release.version ||
        latest.assets[0]?.sha256 !== asset.sha256
      )
        throw new Error(
          "The selected version was replaced or withdrawn; check again",
        );
      await mkdir(this.options.directory, { recursive: true });
      const response = await this.response(
        asset.url,
        AbortSignal.any([signal, AbortSignal.timeout(30 * 60 * 1000)]),
      );
      const handle = await open(partial, "w");
      let received = 0,
        emitted = 0;
      try {
        for await (const chunk of responseChunks(response.body!)) {
          received += chunk.byteLength;
          if (received > asset.bytes)
            throw new Error("Update download exceeds declared size");
          await handle.writeFile(chunk);
          if (Date.now() - emitted > 120) {
            emitted = Date.now();
            this.emit({
              received,
              progress: Math.min(
                99,
                Math.floor((received / asset.bytes) * 100),
              ),
            });
          }
        }
      } finally {
        await handle.close();
      }
      signal.throwIfAborted();
      this.emit({ phase: "verifying", received, progress: 99 });
      await this.verify(partial, asset);
      await rename(partial, destination);
      await writeFile(
        join(this.options.directory, "ready.json"),
        JSON.stringify(release),
      );
      this.emit({ phase: "ready", received: asset.bytes, progress: 100 });
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      this.emit({
        phase: signal.aborted ? "available" : "error",
        error: signal.aborted
          ? undefined
          : error instanceof Error
            ? error.message
            : String(error),
        received: 0,
        progress: 0,
      });
    }
  }
  cancel() {
    this.abort?.abort();
  }
  private installing = false;
  async install(): Promise<void> {
    if (this.installing) return;
    if (!this.options.canInstall || !this.options.install)
      throw new Error(
        "Restart installation is available only in the installed Windows x64 application",
      );
    if (this.state.phase !== "ready" || !this.state.release)
      throw new Error("Download and verify the update first");
    this.installing = true;
    try {
      if (await this.options.busy?.())
        throw new Error(
          "Tasks are still running; finish them before restarting",
        );
      const latest = await this.latest(),
        asset = this.state.release.assets[0]!;
      if (
        latest.version !== this.state.release.version ||
        latest.assets[0]?.sha256 !== asset.sha256
      )
        throw new Error(
          "The downloaded version is no longer the published version; check again",
        );
      const warnings = (await this.options.warnings?.(latest)) ?? [];
      if (warnings.length) {
        this.emit({ warnings });
        throw new Error("Resolve incompatible plugins before updating");
      }
      await this.verify(this.file(asset), asset);
      if (await this.options.busy?.())
        throw new Error(
          "Tasks are still running; finish them before restarting",
        );
      this.emit({ phase: "installing", error: undefined });
      await this.options.install(this.file(asset), asset);
    } catch (error) {
      this.emit({
        phase: "ready",
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.installing = false;
    }
  }
}
