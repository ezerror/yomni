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
} from "@anypal/contracts";
import { AccountStore } from "./account-store";

type Login = {
  id: string;
  accountId: string;
  vendorId: string;
  controller: AbortController;
  prompts: Map<
    string,
    { resolve(value: string): void; reject(error: Error): void }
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
  constructor(
    private readonly store: AccountStore,
    private readonly catalog: MutableModels,
    private readonly collection: (account: VendorAccount) => MutableModels,
    private readonly discard: (accountId: string) => void,
    private readonly modelInfo: (
      vendorId: string,
      model: Model<Api>,
    ) => Promise<VendorModel>,
    private readonly emit: (event: VendorLoginEvent) => void,
    private readonly openExternal: (url: string) => Promise<void>,
  ) {}
  async start(vendorId: string): Promise<{ loginId: string }> {
    const vendor = this.catalog.getProvider(vendorId);
    if (!vendor?.auth.oauth) throw new Error("此厂商不支持账户登录");
    const account = await this.store.create(
      vendorId,
      vendor.auth.oauth.name ?? vendor.name,
    );
    const login: Login = {
      id: randomUUID(),
      accountId: account.id,
      vendorId,
      controller: new AbortController(),
      prompts: new Map(),
    };
    this.active.set(login.id, login);
    void this.run(login, account);
    return { loginId: login.id };
  }
  respond(loginId: string, promptId: string, value: string): void {
    const prompt = this.active.get(loginId)?.prompts.get(promptId);
    if (!prompt) throw new Error("登录问题已失效");
    prompt.resolve(value);
  }
  cancel(loginId: string): void {
    this.active.get(loginId)?.controller.abort();
  }
  cancelAccount(accountId: string): void {
    for (const login of this.active.values())
      if (login.accountId === accountId) login.controller.abort();
  }
  private async run(login: Login, account: VendorAccount): Promise<void> {
    const push = (event: EventBody) =>
      this.emit({
        ...event,
        loginId: login.id,
        vendorId: login.vendorId,
      } as VendorLoginEvent);
    const interaction: AuthInteraction = {
      signal: login.controller.signal,
      prompt: (prompt) => this.prompt(login, prompt),
      notify: (event) => {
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
      const models = this.collection(account);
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
      push({ type: "done", accountId: account.id });
    } catch (error) {
      this.discard(account.id);
      await this.store.remove(account.id).catch(() => undefined);
      push(
        login.controller.signal.aborted
          ? { type: "cancelled" }
          : {
              type: "error",
              message: error instanceof Error ? error.message : String(error),
            },
      );
    } finally {
      for (const pending of login.prompts.values())
        pending.reject(new Error("登录已结束"));
      this.active.delete(login.id);
    }
  }
  private prompt(login: Login, prompt: AuthPrompt): Promise<string> {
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
        this.emit({
          loginId: login.id,
          vendorId: login.vendorId,
          type: "promptCancelled",
          promptId,
        });
        finish(undefined, new Error("登录已取消"));
      };
      login.prompts.set(promptId, {
        resolve: (value) => finish(value),
        reject: (error) => finish(undefined, error),
      });
      prompt.signal?.addEventListener("abort", abort, { once: true });
      login.controller.signal.addEventListener("abort", abort, { once: true });
      this.emit({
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
      });
      if (prompt.signal?.aborted || login.controller.signal.aborted) abort();
    });
  }
}
