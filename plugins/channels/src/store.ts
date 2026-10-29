import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { PluginLocalDataApi } from "@anypal/contracts";
import type { ChannelAccount, ChannelMessage } from "./types";
import { definition, normalizeFields, validateAccount } from "./catalog";
import { normalizeProxyCredentials, safeProxyUrl } from "./proxy-credentials";

export interface ChannelRoute {
  key: string;
  accountId: string;
  conversationId: string;
  threadId?: string;
  projectId: string;
  sessionId: string;
  updatedAt: number;
  activeRunId?: string;
  lastOutcome?: string;
}
interface StoredAccount extends Omit<ChannelAccount, "fields"> {
  protectedFields: string;
}
interface State {
  version: 1;
  accounts: StoredAccount[];
  routes: ChannelRoute[];
  seen: { key: string; at: number; status: "processing" | "done" | "failed" }[];
}
export type PublicAccount = Omit<ChannelAccount, "fields"> & {
  fields: Record<string, unknown>;
  secretKeys: string[];
};
export function routeKey(
  accountId: string,
  message: Pick<ChannelMessage, "conversationId" | "threadId">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        accountId,
        message.conversationId,
        message.threadId ?? "",
      ]),
    )
    .digest("hex");
}
export function messageKey(
  accountId: string,
  message: Pick<ChannelMessage, "id" | "conversationId" | "threadId">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        accountId,
        message.conversationId,
        message.threadId ?? "",
        message.id,
      ]),
    )
    .digest("hex");
}
export class ChannelStore {
  private state: State = { version: 1, accounts: [], routes: [], seen: [] };
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    private path: string,
    private secrets: Pick<PluginLocalDataApi, "protect" | "unprotect">,
  ) {}
  async initialize(): Promise<void> {
    try {
      const value = JSON.parse(await readFile(this.path, "utf8")) as State;
      if (
        value.version !== 1 ||
        !Array.isArray(value.accounts) ||
        !Array.isArray(value.routes) ||
        !Array.isArray(value.seen)
      )
        throw new Error("Unsupported channel storage");
      this.state = value;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private transaction<T>(mutate: (state: State) => T | Promise<T>): Promise<T> {
    const work = this.chain.then(async () => {
      const next = structuredClone(this.state);
      const result = await mutate(next);
      await mkdir(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
      await rename(temporary, this.path);
      this.state = next;
      return result;
    });
    this.chain = work.catch(() => {});
    return work;
  }
  async accounts(): Promise<ChannelAccount[]> {
    await this.chain;
    return Promise.all(
      this.state.accounts.map(async ({ protectedFields, ...account }) => ({
        ...structuredClone(account),
        fields: normalizeProxyCredentials(
          account.kind,
          JSON.parse(await this.secrets.unprotect(protectedFields)) as Record<
            string,
            unknown
          >,
          { preserveInvalid: true },
        ),
      })),
    );
  }
  async publicAccounts(): Promise<PublicAccount[]> {
    return (await this.accounts()).map((account) => {
      const fields = { ...account.fields },
        secretKeys: string[] = [];
      // Account fields may contain nested tokens from QR login. Only explicitly
      // non-secret schema fields cross the frontend boundary.
      const safe: Record<string, unknown> = {};
      for (const item of definition(account.kind).fields) {
        if (item.secret) {
          if (fields[item.key]) secretKeys.push(item.key);
        } else if (fields[item.key] !== undefined)
          safe[item.key] =
            item.key === "http_proxy"
              ? safeProxyUrl(fields[item.key])
              : fields[item.key];
      }
      if (fields.group_activation !== undefined)
        safe.group_activation = fields.group_activation;
      return { ...account, fields: safe, secretKeys };
    });
  }
  async save(input: ChannelAccount): Promise<ChannelAccount> {
    const old = (await this.accounts()).find((item) => item.id === input.id);
    if (old && old.kind !== input.kind)
      throw new Error("Channel type cannot change");
    // Canonicalize this input before old secrets are merged. Otherwise an old
    // standalone auth value would hide newly supplied URL credentials.
    const incomingFields = normalizeProxyCredentials(input.kind, input.fields);
    const account: ChannelAccount = {
      ...input,
      id: old?.id ?? randomUUID(),
      name: input.name.trim(),
      fields: normalizeFields(input.kind, {
        ...old?.fields,
        ...incomingFields,
      }),
    };
    // A masked/empty input keeps existing credentials. Removal is explicit via deleting the account.
    for (const field of definition(account.kind).fields)
      if (field.secret && old?.fields[field.key] && !incomingFields[field.key])
        account.fields[field.key] = old.fields[field.key];
    validateAccount(account);
    const { fields, ...rest } = account;
    const protectedFields = await this.secrets.protect(JSON.stringify(fields));
    await this.transaction((state) => {
      const index = state.accounts.findIndex((item) => item.id === account.id);
      const saved = { ...rest, protectedFields };
      if (index < 0) state.accounts.push(saved);
      else state.accounts[index] = saved;
      if (
        old &&
        (old.projectId !== account.projectId ||
          JSON.stringify(old.executor) !== JSON.stringify(account.executor))
      )
        state.routes = state.routes.filter(
          (route) => route.accountId !== account.id,
        );
    });
    return account;
  }
  async remove(id: string): Promise<void> {
    await this.transaction((state) => {
      state.accounts = state.accounts.filter((item) => item.id !== id);
      state.routes = state.routes.filter((item) => item.accountId !== id);
    });
  }
  async routes(): Promise<ChannelRoute[]> {
    await this.chain;
    return structuredClone(this.state.routes);
  }
  async route(
    accountId: string,
    message: ChannelMessage,
  ): Promise<ChannelRoute | undefined> {
    return (await this.routes()).find(
      (item) => item.key === routeKey(accountId, message),
    );
  }
  async saveRoute(route: ChannelRoute): Promise<void> {
    await this.transaction((state) => {
      const index = state.routes.findIndex((item) => item.key === route.key);
      if (index < 0) state.routes.push(route);
      else state.routes[index] = route;
    });
  }
  async resetRoute(key: string): Promise<void> {
    await this.transaction((state) => {
      state.routes = state.routes.filter((item) => item.key !== key);
    });
  }
  async claim(key: string): Promise<boolean> {
    return this.transaction((state) => {
      if (state.seen.some((item) => item.key === key)) return false;
      state.seen = state.seen
        .filter((item) => item.at > Date.now() - 7 * 86400000)
        .slice(-19999);
      state.seen.push({ key, at: Date.now(), status: "processing" });
      return true;
    });
  }
  async complete(key: string, failed = false): Promise<void> {
    await this.transaction((state) => {
      const item = state.seen.find((entry) => entry.key === key);
      if (item) item.status = failed ? "failed" : "done";
    });
  }
}
