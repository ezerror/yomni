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
import { compareAppVersions, parseAppRelease } from "./release";
import { UpdateSources, responseChunks, sameInstaller } from "./update-sources";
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
  private readonly sources: UpdateSources;
  private listeners = new Set<(state: AppUpdateState) => void>();
  private checking?: Promise<AppUpdateState> | undefined;
  private downloading?: Promise<void> | undefined;
  private abort?: AbortController | undefined;
  private timer?: ReturnType<typeof setInterval> | undefined;
  private startup?: ReturnType<typeof setTimeout> | undefined;
  constructor(private options: AppUpdateOptions) {
    this.sources = new UpdateSources(options.request);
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
  check(quiet = false): Promise<AppUpdateState> {
    if (this.checking) return this.checking;
    if (["downloading", "verifying", "installing"].includes(this.state.phase))
      return Promise.resolve(this.snapshot());
    const previous = this.snapshot();
    this.emit({ phase: "checking", error: undefined });
    this.checking = (async () => {
      try {
        const { release } = await this.sources.latest(this.options.signal);
        const newer =
          compareAppVersions(release.version, this.state.currentVersion) > 0;
        const sameReady =
          previous.phase === "ready" &&
          !!previous.release &&
          sameInstaller(previous.release, release);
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
    this.downloading = this.transfer(
      release,
      this.options.signal
        ? AbortSignal.any([this.abort.signal, this.options.signal])
        : this.abort.signal,
    ).finally(() => {
      this.downloading = undefined;
      this.abort = undefined;
    });
    void this.downloading;
  }
  private async receive(
    feed: string,
    release: AppRelease,
    partial: string,
    offset: number,
    signal: AbortSignal,
  ) {
    const asset = release.assets[0]!;
    const idle = new AbortController();
    const timeout = setTimeout(() => idle.abort(), 20000);
    const attempt = AbortSignal.any([
      idle.signal,
      signal,
      AbortSignal.timeout(30 * 60 * 1000),
    ]);
    try {
      const { body, append } = await this.sources.installer(
        feed,
        release,
        offset,
        attempt,
      );
      let received = append ? offset : 0,
        emitted = 0;
      const handle = await open(partial, append ? "a" : "w");
      try {
        for await (const chunk of responseChunks(body)) {
          attempt.throwIfAborted();
          timeout.refresh();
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
      if (received !== asset.bytes)
        throw new Error("Update installer size mismatch");
    } finally {
      clearTimeout(timeout);
      idle.abort();
    }
  }

  private async fetchInstaller(
    release: AppRelease,
    sources: string[],
    partial: string,
    signal: AbortSignal,
  ) {
    const asset = release.assets[0]!;
    let failure: unknown;
    for (const feed of sources) {
      // A stale or corrupt prefix must not prevent a clean retry on this source.
      let offset = await stat(partial).then(
        (s) => s.size,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return 0;
          throw error;
        },
      );
      if (offset > asset.bytes) offset = 0;
      for (;;) {
        signal.throwIfAborted();
        this.emit({
          phase: "downloading",
          received: offset,
          progress: Math.min(99, Math.floor((offset / asset.bytes) * 100)),
        });
        try {
          if (offset !== asset.bytes)
            await this.receive(feed, release, partial, offset, signal);
        } catch (error) {
          failure = error;
          if (offset && (error as { status?: number }).status === 416) {
            offset = 0;
            continue;
          }
          break;
        }
        signal.throwIfAborted();
        this.emit({ phase: "verifying", received: asset.bytes, progress: 99 });
        try {
          await this.verify(partial, asset);
          return;
        } catch (error) {
          failure = error;
          await rm(partial, { force: true });
          if (!offset) break;
          offset = 0;
        }
      }
    }
    throw failure;
  }

  private async transfer(release: AppRelease, signal: AbortSignal) {
    const asset = release.assets[0]!,
      destination = this.file(asset),
      partial = destination + ".part";
    try {
      const { release: latest, sources } = await this.sources.latest(signal);
      if (!sameInstaller(latest, release))
        throw new Error(
          "The selected version was replaced or withdrawn; check again",
        );
      await mkdir(this.options.directory, { recursive: true });
      await this.fetchInstaller(release, sources, partial, signal);
      signal.throwIfAborted();
      await rename(partial, destination);
      await writeFile(
        join(this.options.directory, "ready.json"),
        JSON.stringify(release),
      );
      this.emit({ phase: "ready", received: asset.bytes, progress: 100 });
    } catch (error) {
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
      const { release: latest } = await this.sources.latest(
          this.options.signal,
        ),
        asset = this.state.release.assets[0]!;
      if (!sameInstaller(latest, this.state.release))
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
