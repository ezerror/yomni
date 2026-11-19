import { randomUUID } from "node:crypto";
import type { Credential } from "@earendil-works/pi-ai";
import type { VendorAccount } from "@yomni/contracts/model-accounts";
import { readJson, writeJson } from "./atomic-json";
export interface SecretCodec {
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

interface StoredAccount extends Omit<VendorAccount, "connected"> {
  readonly encryptedCredential: string;
}

/** Account metadata and encrypted refresh credentials share one atomic record. */
export class AccountStore {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly path: string,
    private readonly codec: SecretCodec,
  ) {}
  flush(): Promise<unknown> {
    return this.writes;
  }

  private read() {
    return readJson<StoredAccount[]>(this.path, []);
  }
  private mutate<T>(
    operation: (rows: StoredAccount[]) => Promise<T>,
  ): Promise<T> {
    const result = this.writes.then(async () => operation(await this.read()));
    this.writes = result.catch(() => undefined);
    return result;
  }
  async list(): Promise<readonly VendorAccount[]> {
    return this.mutate(async (rows) =>
      rows.map(({ encryptedCredential, ...row }) => ({
        ...row,
        connected: Boolean(encryptedCredential),
      })),
    );
  }
  async create(vendorId: string, vendorName: string): Promise<VendorAccount> {
    return this.mutate(async (rows) => {
      const row: StoredAccount = {
        id: randomUUID(),
        vendorId,
        vendorName,
        label: vendorName,
        enabled: true,
        models: [],
        selectedModelIds: [],
        updatedAt: new Date().toISOString(),
        encryptedCredential: "",
      };
      await writeJson(this.path, [...rows, row]);
      const { encryptedCredential, ...publicRow } = row;
      return { ...publicRow, connected: false };
    });
  }
  async update(
    id: string,
    patch: Partial<
      Pick<
        StoredAccount,
        | "models"
        | "selectedModelIds"
        | "enabled"
        | "label"
        | "modelConfigurations"
        | "modelBudgets"
        | "defaultHarness"
      >
    >,
  ): Promise<VendorAccount> {
    return this.mutate(async (rows) => {
      const current = rows.find((row) => row.id === id);
      if (!current) throw new Error("Model account not found");
      const updated = {
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      if (updated.defaultHarness === "") delete updated.defaultHarness;
      await writeJson(
        this.path,
        rows.map((row) => (row.id === id ? updated : row)),
      );
      const { encryptedCredential, ...publicRow } = updated;
      return { ...publicRow, connected: Boolean(encryptedCredential) };
    });
  }
  async remove(id: string): Promise<void> {
    await this.mutate(async (rows) => {
      if (!rows.some((row) => row.id === id))
        throw new Error("Model account not found");
      await writeJson(
        this.path,
        rows.filter((row) => row.id !== id),
      );
    });
  }
  async credential(id: string): Promise<Credential | undefined> {
    return this.mutate(async (rows) => {
      const row = rows.find((item) => item.id === id);
      return row?.encryptedCredential
        ? (JSON.parse(
            await this.codec.decrypt(row.encryptedCredential),
          ) as Credential)
        : undefined;
    });
  }
  async setCredential(id: string, credential: Credential): Promise<Credential> {
    return this.mutate(async (rows) => {
      const current = rows.find((row) => row.id === id);
      if (!current) throw new Error("Model account not found");
      const updated = {
        ...current,
        encryptedCredential: await this.codec.encrypt(
          JSON.stringify(credential),
        ),
      };
      await writeJson(
        this.path,
        rows.map((row) => (row.id === id ? updated : row)),
      );
      return credential;
    });
  }
  async clearCredential(id: string): Promise<void> {
    await this.mutate(async (rows) => {
      await writeJson(
        this.path,
        rows.map((row) =>
          row.id === id ? { ...row, encryptedCredential: "" } : row,
        ),
      );
    });
  }
}
