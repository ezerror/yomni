import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type {
  ApplicationAppearanceSnapshot,
  ApplicationThemeMode,
} from "@anypal/contracts/application-appearance";

export class AppearancePreferences {
  private value: ApplicationAppearanceSnapshot = {
    revision: 0,
    mode: "system",
  };
  private writing = Promise.resolve();
  private readonly listeners = new Set<
    (snapshot: ApplicationAppearanceSnapshot) => void
  >();

  constructor(private readonly path: string) {}

  async initialize(): Promise<void> {
    try {
      const data = JSON.parse(await readFile(this.path, "utf8"));
      if (["system", "light", "dark"].includes(data.mode))
        this.value = {
          mode: data.mode,
          revision:
            Number.isSafeInteger(data.revision) && data.revision >= 0
              ? data.revision
              : 0,
        };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn("Appearance preferences could not be restored", error);
    }
  }

  snapshot(): ApplicationAppearanceSnapshot {
    return { ...this.value };
  }

  setMode(mode: ApplicationThemeMode): Promise<ApplicationAppearanceSnapshot> {
    const operation = this.writing.then(async () => {
      if (this.value.mode === mode) return this.snapshot();
      const next = { revision: this.value.revision + 1, mode };
      await mkdir(dirname(this.path), { recursive: true });
      await writeFile(this.path + ".next", JSON.stringify(next) + "\n", "utf8");
      await rename(this.path + ".next", this.path);
      this.value = next;
      for (const listener of this.listeners) listener(this.snapshot());
      return this.snapshot();
    });
    this.writing = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  subscribe(
    listener: (snapshot: ApplicationAppearanceSnapshot) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
