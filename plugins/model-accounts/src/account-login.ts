import { randomUUID } from "node:crypto";
import type {
  Api,
  AuthInteraction,
  AuthPrompt,
  Model,
  MutableModels,
} from "@earendil-works/pi-ai";
import type {
  VendorAccount,
  VendorLoginEvent,
  VendorModel,
  VendorLoginStatus,
} from "@anypal/contracts/model-accounts";
import { AccountStore } from "./account-store";

type Login = {
  id: string;
  accountId: string;
  vendorId: string;
  owner: string;
  ownerSignal: AbortSignal | undefined;
  controller: AbortController;
  detach(): void;
  prompts: Map<
    string,
    {
      event: Extract<VendorLoginEvent, { readonly type: "prompt" }>;
      resolve(value: string): void;
      reject(error: Error): void;
    }
  >;
};
type EventBody = VendorLoginEvent extends infer Variant
  ? Variant extends unknown
    ? Omit<Variant, "loginId" | "vendorId">
    : never
  : never;

/** Owns the browser/device-code/prompt lifecycle; no token crosses the renderer. */
export class AccountLogin {
  private readonly active = new Map<string, Login>();
  private readonly statuses = new Map<
    string,
    { owner: string; signal: AbortSignal | undefined; value: VendorLoginStatus }
  >();
  private readonly pending = new Set<Promise<void>>();
  private closed = false;
  constructor(
    private readonly store: AccountStore,
    private readonly catalog: MutableModels,
    private readonly collection: (
      account: VendorAccount,
      signal: AbortSignal,
    ) => MutableModels,
    private readonly discard: (accountId: string) => void,
    private readonly modelInfo: (
      vendorId: string,
      model: Model<Api>,
    ) => Promise<VendorModel>,
    private readonly emit: (event: VendorLoginEvent) => void,
    private readonly openExternal: (url: string) => Promise<void>,
    private readonly signal: AbortSignal,
  ) {}
  async start(
    vendorId: string,
    owner: string,
    ownerSignal?: AbortSignal,
    authorizationSignal?: AbortSignal,
  ): Promise<{ loginId: string }> {
    this.signal.throwIfAborted();
    ownerSignal?.throwIfAborted();
    authorizationSignal?.throwIfAborted();
    if (this.closed) throw new Error("Account login is closed");
    const vendor = this.catalog.getProvider(vendorId);
    if (!vendor?.auth.oauth)
      throw new Error("This vendor does not support account sign-in");
    const account = await this.store.create(
      vendorId,
      vendor.auth.oauth.name ?? vendor.name,
    );
    const login: Login = {
      id: randomUUID(),
      accountId: account.id,
      vendorId,
      owner,
      ownerSignal,
      controller: new AbortController(),
      detach: () => {},
      prompts: new Map(),
    };
    const abort = () =>
      login.controller.abort(new Error("Account login cancelled"));
    this.signal.addEventListener("abort", abort, { once: true });
    ownerSignal?.addEventListener("abort", abort, { once: true });
    authorizationSignal?.addEventListener("abort", abort, { once: true });
    login.detach = () => {
      this.signal.removeEventListener("abort", abort);
      ownerSignal?.removeEventListener("abort", abort);
      authorizationSignal?.removeEventListener("abort", abort);
    };
    this.active.set(login.id, login);
    this.statuses.set(login.id, {
      owner,
      signal: ownerSignal,
      value: {
        loginId: login.id,
        vendorId,
        accountId: account.id,
        state: "pending",
        prompts: [],
      },
    });
    if (
      this.signal.aborted ||
      ownerSignal?.aborted ||
      authorizationSignal?.aborted
    )
      abort();
    const pending = this.run(login, account);
    this.pending.add(pending);
    void pending.finally(() => this.pending.delete(pending)).catch(() => {});
    return { loginId: login.id };
  }
  respond(
    loginId: string,
    promptId: string,
    value: string,
    owner: string,
    ownerSignal?: AbortSignal,
  ): void {
    this.assertOwner(loginId, owner, ownerSignal);
    const prompt = this.active.get(loginId)?.prompts.get(promptId);
    if (!prompt) throw new Error("The sign-in prompt has expired");
    prompt.resolve(value);
  }
  cancel(loginId: string, owner: string, ownerSignal?: AbortSignal): void {
    this.assertOwner(loginId, owner, ownerSignal);
    this.active.get(loginId)?.controller.abort();
  }
  status(
    loginId: string,
    owner: string,
    ownerSignal?: AbortSignal,
  ): VendorLoginStatus {
    this.assertOwner(loginId, owner, ownerSignal);
    return structuredClone({
      ...this.statuses.get(loginId)!.value,
      prompts: [...(this.active.get(loginId)?.prompts.values() ?? [])].map(
        (prompt) => prompt.event,
      ),
    });
  }
  private assertOwner(
    loginId: string,
    owner: string,
    signal?: AbortSignal,
  ): void {
    const status = this.statuses.get(loginId);
    if (status?.owner !== owner || status.signal !== signal)
      throw new Error("Account login is unavailable");
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const login of this.active.values()) login.controller.abort();
    await Promise.allSettled([...this.pending]);
  }
  cancelAccount(accountId: string): void {
    for (const login of this.active.values())
      if (login.accountId === accountId) login.controller.abort();
  }
  private async run(login: Login, account: VendorAccount): Promise<void> {
    const push = (event: EventBody) => {
      if (this.active.get(login.id) !== login) return;
      if (
        login.controller.signal.aborted &&
        !["cancelled", "error", "promptCancelled"].includes(event.type)
      )
        return;
      const value = {
        ...event,
        loginId: login.id,
        vendorId: login.vendorId,
      } as VendorLoginEvent;
      const state =
        event.type === "done" ||
        event.type === "cancelled" ||
        event.type === "error"
          ? event.type
          : "pending";
      this.statuses.set(login.id, {
        owner: login.owner,
        signal: login.ownerSignal,
        value: {
          loginId: login.id,
          vendorId: login.vendorId,
          accountId: login.accountId,
          state,
          prompts: [],
          lastEvent: value,
        },
      });
      if (this.statuses.size > 128) {
        const old = [...this.statuses.keys()].find(
          (key) => !this.active.has(key),
        );
        if (old) this.statuses.delete(old);
      }
      this.emit(value);
    };
    const interaction: AuthInteraction = {
      signal: login.controller.signal,
      prompt: (prompt) => this.prompt(login, prompt, push),
      notify: (event) => {
        if (login.controller.signal.aborted) return;
        if (event.type === "auth_url") {
          void this.openExternal(event.url).then(
            () =>
              push({
                type: "authUrl",
                url: event.url,
                opened: true,
                ...(event.instructions
                  ? { instructions: event.instructions }
                  : {}),
              }),
            () =>
              push({
                type: "authUrl",
                url: event.url,
                opened: false,
                ...(event.instructions
                  ? { instructions: event.instructions }
                  : {}),
              }),
          );
        } else if (event.type === "device_code")
          push({
            type: "deviceCode",
            userCode: event.userCode,
            verificationUri: event.verificationUri,
          });
        else push({ type: event.type, message: event.message });
      },
    };
    try {
      const models = this.collection(account, login.controller.signal);
      login.controller.signal.throwIfAborted();
      await models.login(login.vendorId, "oauth", interaction);
      login.controller.signal.throwIfAborted();
      await models.refresh({
        providers: [login.vendorId],
        signal: login.controller.signal,
      });
      const available = await Promise.all(
        (await models.getAvailable(login.vendorId)).map((model) =>
          this.modelInfo(login.vendorId, model),
        ),
      );
      await this.store.update(account.id, {
        models: available,
        // A signed-in account opens with every model the vendor serves selected;
        // a subscription is usable without manual picks.
        selectedModelIds: available.map((model) => model.id),
      });
      login.controller.signal.throwIfAborted();
      push({ type: "done", accountId: account.id });
    } catch (error) {
      this.discard(account.id);
      await this.store.remove(account.id).catch(() => undefined);
      push(
        login.controller.signal.aborted
          ? { type: "cancelled" }
          : {
              type: "error",
              message: "Account sign-in failed. Try again.",
            },
      );
    } finally {
      for (const pending of login.prompts.values())
        pending.reject(new Error("Account sign-in finished"));
      this.active.delete(login.id);
      login.detach();
    }
  }
  private prompt(
    login: Login,
    prompt: AuthPrompt,
    push: (event: EventBody) => void,
  ): Promise<string> {
    const promptId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (value?: string, error?: Error) => {
        login.prompts.delete(promptId);
        prompt.signal?.removeEventListener("abort", abort);
        login.controller.signal.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve(value ?? "");
      };
      const abort = () => {
        push({
          type: "promptCancelled",
          promptId,
        });
        finish(undefined, new Error("Account sign-in cancelled"));
      };
      const event = {
        loginId: login.id,
        vendorId: login.vendorId,
        type: "prompt",
        promptId,
        promptType: prompt.type,
        message: prompt.message,
        ...(prompt.type === "select"
          ? {
              options: prompt.options.map((option) => ({
                id: option.id,
                label: option.label,
              })),
            }
          : {}),
      } as Extract<VendorLoginEvent, { readonly type: "prompt" }>;
      login.prompts.set(promptId, {
        event,
        resolve: (value) => finish(value),
        reject: (error) => finish(undefined, error),
      });
      prompt.signal?.addEventListener("abort", abort, { once: true });
      login.controller.signal.addEventListener("abort", abort, { once: true });
      push(event);
      if (prompt.signal?.aborted || login.controller.signal.aborted) abort();
    });
  }
}
