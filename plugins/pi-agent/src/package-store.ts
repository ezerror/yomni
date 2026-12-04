import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { piCommand } from "./native-process";
import { piUnavailable } from "./executable";

export interface PiPackage {
  source: string;
  enabled: boolean;
}
export interface PiPackageSnapshot {
  packages: PiPackage[];
  activeRuns: number;
}
export type PackageAction =
  | "install"
  | "update"
  | "remove"
  | "enable"
  | "disable";
export class PiPackageStore {
  private work = Promise.resolve();
  private runs = 0;
  private initialized?: Promise<void>;
  private sessions = new Set<string>();
  constructor(
    readonly home: string,
    private readonly executable: (signal: AbortSignal) => Promise<string | undefined>,
  ) {}
  async entry(signal: AbortSignal) {
    const executable = await this.executable(signal);
    if (!executable) throw new Error(piUnavailable);
    return executable;
  }
  private async json(file: string, fallback: any): Promise<any> {
    try {
      return JSON.parse(await readFile(join(this.home, file), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
      throw error;
    }
  }
  private async save(file: string, data: unknown): Promise<void> {
    await mkdir(this.home, { recursive: true });
    const target = join(this.home, file);
    await writeFile(target + ".tmp", JSON.stringify(data, null, 2), {
      mode: 0o600,
    });
    await rename(target + ".tmp", target);
  }
  initialize(): Promise<void> {
    return (this.initialized ??= this.initializeHome().catch((error) => {
      this.initialized = undefined;
      throw error;
    }));
  }
  private async initializeHome(): Promise<void> {
    await mkdir(this.home, { recursive: true });
    const settings = await this.json("settings.json", null);
    if (!settings)
      await this.save("settings.json", {
        packages: [],
        retry: { enabled: true, maxRetries: 3 },
        compaction: { enabled: true },
      });
  }
  async snapshot(): Promise<PiPackageSnapshot> {
    await this.work;
    return this.readSnapshot();
  }
  private async readSnapshot(): Promise<PiPackageSnapshot> {
    await this.initialize();
    const settings = await this.json("settings.json", {});
    const disabled: PiPackage[] = await this.json(
      "yomni-disabled-packages.json",
      [],
    );
    const enabled = (settings.packages ?? []).map((item: any) => ({
      source: typeof item === "string" ? item : item.source,
      enabled: true,
    }));
    return {
      activeRuns: this.runs,
      packages: [
        ...enabled,
        ...disabled.filter(
          (item) =>
            !enabled.some((other: PiPackage) => item.source === other.source),
        ),
      ],
    };
  }
  async acquire(session?: string): Promise<() => void> {
    const admitted = this.work.then(async () => {
      await this.initialize();
      if (session && this.sessions.has(session))
        throw new Error(
          "Wait for this Pi conversation to finish before starting another run.",
        );
      if (session) this.sessions.add(session);
      this.runs++;
    });
    this.work = admitted.then(
      () => {},
      () => {},
    );
    await admitted;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.runs--;
        if (session) this.sessions.delete(session);
      }
    };
  }
  mutate(
    action: PackageAction,
    source: string,
    signal: AbortSignal,
  ): Promise<PiPackageSnapshot> {
    const task = this.work.then(async () => {
      if (this.runs)
        throw new Error(
          "Wait for active Pi runs to finish before changing extensions.",
        );
      if (
        !["install", "update", "remove", "enable", "disable"].includes(action)
      )
        throw new Error("Choose a supported Pi package operation.");
      if (
        action !== "update" &&
        (!source.trim() || source.length > 2048 || /[\r\n\0]/.test(source))
      )
        throw new Error("Enter a Pi package source.");
      signal.throwIfAborted();
      await this.initialize();
      const settings = await this.json("settings.json", {});
      const disabled: PiPackage[] = await this.json(
        "yomni-disabled-packages.json",
        [],
      );
      const same = (item: any) =>
        (typeof item === "string" ? item : item.source) === source;
      const active = (settings.packages ?? []).find(same);
      if (action === "disable") {
        if (!active) throw new Error("Refresh the Pi package list and retry.");
        settings.packages = settings.packages.filter(
          (item: any) => !same(item),
        );
        await this.save("yomni-disabled-packages.json", [
          ...disabled.filter((item) => item.source !== source),
          { source, enabled: false, entry: active },
        ]);
        await this.save("settings.json", settings);
      } else if (action === "enable") {
        const item = disabled.find((item) => item.source === source) as
          | (PiPackage & { entry?: unknown })
          | undefined;
        if (!item) throw new Error("Refresh the Pi package list and retry.");
        settings.packages = [
          ...(settings.packages ?? []).filter((item: any) => !same(item)),
          item.entry ?? source,
        ];
        await this.save("settings.json", settings);
        await this.save(
          "yomni-disabled-packages.json",
          disabled.filter((item) => item.source !== source),
        );
      } else {
        if (action === "remove" && !active) {
          settings.packages = [...(settings.packages ?? []), source];
          await this.save("settings.json", settings);
        }
        await piCommand(
          await this.entry(signal),
          action === "update"
            ? ["update", "--extensions", "--no-approve"]
            : [action, source, "--no-approve"],
          this.home,
          signal,
        );
        if (action !== "update")
          await this.save(
            "yomni-disabled-packages.json",
            disabled.filter((item) => item.source !== source),
          );
      }
      return this.readSnapshot();
    });
    this.work = task.then(
      () => {},
      () => {},
    );
    return task;
  }
}
