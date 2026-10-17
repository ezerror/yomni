import { readJson, writeJson } from "../../infrastructure/atomic-json";

/** Account-local preferences; unavailable providers stay selected until the user changes them. */
export class DefaultProviderStore {
  private values: Record<string, string> = {};
  private pending: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}
  async initialize(): Promise<void> {
    const value = await readJson<unknown>(this.file, {});
    if (value && typeof value === "object" && !Array.isArray(value))
      this.values = Object.fromEntries(
        Object.entries(value).filter(
          ([key, id]) =>
            key.length <= 120 && typeof id === "string" && id.length <= 200,
        ),
      );
  }
  get(capability: string): string | undefined {
    return this.values[capability];
  }
  set(capability: string, provider: string | undefined): Promise<void> {
    const operation = this.pending.then(async () => {
      const next = { ...this.values };
      if (provider) next[capability] = provider;
      else delete next[capability];
      await writeJson(this.file, next);
      this.values = next;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}
