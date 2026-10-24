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
        Object.entries(value)
          .filter(
            ([key, id]) =>
              key.length <= 140 && typeof id === "string" && id.length <= 200,
          )
          .map(([key, id]) => [key.includes("@") ? key : `${key}@1`, id]),
      );
  }
  get(capability: string, version: number): string | undefined {
    return this.values[`${capability}@${version}`];
  }
  set(
    capability: string,
    version: number,
    provider: string | undefined,
  ): Promise<void> {
    const operation = this.pending.then(async () => {
      const next = { ...this.values };
      const key = `${capability}@${version}`;
      if (provider) next[key] = provider;
      else delete next[key];
      await writeJson(this.file, next);
      this.values = next;
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}
