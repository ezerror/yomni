import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { readJson, writeJson } from "./atomic-json";

export interface SessionCodec {
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

/** The session is OS-encrypted; PKCE verifiers exist only for this activation. */
export class AuthStorage {
  readonly key: string;
  private readonly file: string;
  private readonly transient = new Map<string, string>();
  private unlockWarning = false;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    directory: string,
    url: string,
    private readonly codec: SessionCodec,
  ) {
    this.key = `yomni-auth-${createHash("sha256").update(url).digest("hex").slice(0, 24)}`;
    this.file = join(directory, `${this.key}.json`);
  }
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation);
    this.queue = pending.catch(() => {});
    return pending;
  }
  getItem(key: string): Promise<string | null> {
    if (key !== this.key)
      return Promise.resolve(this.transient.get(key) ?? null);
    return this.serialize(async () => {
      const record = z
        .object({ ciphertext: z.string().nullable() })
        .parse(await readJson(this.file, { ciphertext: null }));
      if (!record.ciphertext) return null;
      try {
        const value = await this.codec.decrypt(record.ciphertext);
        this.unlockWarning = false;
        return value;
      } catch {
        if (!this.unlockWarning)
          console.warn("Protected account session requires sign-in again");
        this.unlockWarning = true;
        // Another OS user or a lost key must sign in again, never trust plaintext.
        return null;
      }
    });
  }
  setItem(key: string, value: string): Promise<void> {
    if (key !== this.key) {
      this.transient.set(key, value);
      return Promise.resolve();
    }
    return this.serialize(async () => {
      const session = JSON.parse(value) as Record<string, unknown>;
      delete session.provider_token;
      delete session.provider_refresh_token;
      const ciphertext = await this.codec.encrypt(JSON.stringify(session));
      await writeJson(this.file, { ciphertext });
    });
  }
  removeItem(key: string): Promise<void> {
    this.transient.delete(key);
    if (key !== this.key) return Promise.resolve();
    return this.serialize(() => writeJson(this.file, { ciphertext: null }));
  }
  async close(): Promise<void> {
    this.transient.clear();
    await this.queue;
  }
}
