import { AsyncLocalStorage } from "node:async_hooks";
import { AuthClient, type Session, type User } from "@supabase/auth-js";
import { z } from "zod";
import type {
  AccountLoginProvider,
  AccountSession,
  RegisterUserAccount,
  UserAccount,
} from "@yomni/contracts/user-accounts";
import type { AuthConfiguration } from "./auth-configuration";
import { AuthStorage, type SessionCodec } from "./auth-storage";
import { oauthCallback } from "./oauth-callback";

type Auth = InstanceType<typeof AuthClient>;

const email = z.string().trim().email().max(254);
const password = z.string().min(10).max(200);
const token = z
  .string()
  .trim()
  .regex(/^\d{6,10}$/);
const displayName = z.string().trim().min(1).max(80);
const publicAvatar = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  if (
    /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value) &&
    value.length <= 200_000
  )
    return value;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      value.length <= 4000
    )
      return value;
  } catch {}
  return undefined;
};
function publicUser(user: User): UserAccount {
  const meta = user.user_metadata;
  const name =
    [
      meta.display_name,
      meta.full_name,
      meta.name,
      user.email?.split("@")[0],
    ].find(
      (value): value is string =>
        typeof value === "string" && value.trim().length > 0,
    ) ?? "Yomni";
  const avatar =
    meta.yomni_avatar === null
      ? undefined
      : publicAvatar(meta.yomni_avatar ?? meta.avatar_url);
  return {
    id: user.id,
    email: user.email ?? "",
    displayName: name.slice(0, 80),
    createdAt: user.created_at,
    ...(avatar ? { avatar } : {}),
  };
}
export function accountFailure(error: unknown): Error {
  if (error instanceof Error && /^account\.[a-zA-Z]+$/.test(error.message))
    return error;
  if (error instanceof z.ZodError) return new Error("account.invalidInput");
  const value = error as { code?: string; status?: number; name?: string };
  if (value?.status === 429) return new Error("account.rateLimited");
  const codes: Record<string, string> = {
    invalid_credentials: "invalidCredentials",
    email_not_confirmed: "emailUnconfirmed",
    user_already_exists: "registrationFailed",
    email_exists: "registrationFailed",
    weak_password: "weakPassword",
    same_password: "samePassword",
    otp_expired: "invalidCode",
    over_email_send_rate_limit: "rateLimited",
    over_request_rate_limit: "rateLimited",
    signup_disabled: "registrationFailed",
    provider_disabled: "providerUnavailable",
    bad_code_verifier: "oauthFailed",
    flow_state_not_found: "oauthFailed",
    flow_state_expired: "oauthFailed",
    session_not_found: "signInAgain",
    refresh_token_not_found: "signInAgain",
    refresh_token_already_used: "signInAgain",
  };
  if (value?.code && codes[value.code])
    return new Error(`account.${codes[value.code]}`);
  if (value?.name === "AuthRetryableFetchError" || value?.name === "TypeError")
    return new Error("account.network");
  return new Error("account.failed");
}

interface Options {
  configuration: AuthConfiguration | null;
  directory: string;
  codec: SessionCodec;
  ensureSecureStorage(): Promise<void>;
  openExternal(url: string, signal: AbortSignal): Promise<void>;
  signal: AbortSignal;
  changed(session: AccountSession): void;
  fetch?: typeof globalThis.fetch;
}

/** Supabase is the identity authority. This provider only exposes the current person's profile. */
export class UserAccountService {
  authenticationEpoch = 0;
  private readonly auth: Auth | undefined;
  private readonly storage: AuthStorage | undefined;
  private readonly requests = new AsyncLocalStorage<AbortSignal>();
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly fetch: typeof globalThis.fetch;
  private current: UserAccount | null = null;
  private providers: AccountLoginProvider[] = [];
  private settingsAt = 0;
  private providerRefresh: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private ready = false;
  private mutating = false;
  private closed = false;
  private unsubscribe: (() => void) | undefined;
  private closing: Promise<void> | undefined;

  constructor(private readonly options: Options) {
    this.signal = AbortSignal.any([options.signal, this.controller.signal]);
    const fetcher = options.fetch ?? globalThis.fetch;
    this.fetch = (input, init) =>
      fetcher(input, {
        ...init,
        signal: AbortSignal.any([
          this.signal,
          AbortSignal.timeout(15_000),
          ...(this.requests.getStore() ? [this.requests.getStore()!] : []),
          ...(init?.signal ? [init.signal] : []),
        ]),
        redirect: "error",
      });
    const config = options.configuration;
    if (!config) return;
    this.storage = new AuthStorage(
      options.directory,
      config.url,
      options.codec,
    );
    this.auth = new AuthClient({
      url: `${config.url}/auth/v1`,
      headers: { apikey: config.publishableKey },
      storageKey: this.storage.key,
      storage: this.storage,
      flowType: "pkce",
      detectSessionInUrl: false,
      persistSession: true,
      autoRefreshToken: false,
      skipAutoInitialize: true,
      fetch: this.fetch,
    });
    const { data } = this.auth.onAuthStateChange((event, session) => {
      if (
        !this.ready ||
        this.mutating ||
        this.closed ||
        event === "INITIAL_SESSION"
      )
        return;
      this.accept(session);
    });
    this.unsubscribe = () => data.subscription.unsubscribe();
  }
  async initialize(): Promise<void> {
    if (!this.auth) {
      this.ready = true;
      return;
    }
    const initialized = await this.auth.initialize();
    if (initialized.error) throw accountFailure(initialized.error);
    const { data } = await this.auth.getSession();
    if (data.session) {
      // Cached user metadata is not proof of a valid identity.
      const verified = await this.auth.getUser();
      if (!verified.error && verified.data.user)
        this.current = publicUser(verified.data.user);
    }
    await this.refreshProviders();
    this.ready = true;
    this.auth.startAutoRefresh();
  }
  async refreshProviders(force = false): Promise<void> {
    const config = this.options.configuration;
    if (!config || (!force && Date.now() - this.settingsAt < 30_000)) return;
    if (this.providerRefresh) return this.providerRefresh;
    this.providerRefresh = this.readProviders(config);
    try {
      await this.providerRefresh;
    } finally {
      this.providerRefresh = undefined;
    }
  }
  private async readProviders(config: AuthConfiguration): Promise<void> {
    try {
      const response = await this.fetch(`${config.url}/auth/v1/settings`, {
        headers: { apikey: config.publishableKey },
      });
      if (!response.ok) return;
      const settings = z
        .object({ external: z.record(z.boolean()) })
        .parse(await response.json());
      const providers = (["google", "github"] as const).filter(
        (provider) => settings.external[provider],
      );
      const changed = providers.join() !== this.providers.join();
      this.providers = providers;
      this.settingsAt = Date.now();
      if (changed && this.ready && !this.closed) this.notify();
    } catch {
      /* Email sign-in remains usable and the next session read can retry. */
    }
  }
  session(): AccountSession {
    return {
      configured: !!this.auth,
      providers: [...this.providers],
      user: this.current,
    };
  }
  requireUser(): UserAccount {
    if (!this.current) throw new Error("account.signInAgain");
    return this.current;
  }
  private accept(session: Session | null) {
    this.current = session?.user ? publicUser(session.user) : null;
    this.notify();
  }
  private notify() {
    if (this.closed) return;
    ++this.authenticationEpoch;
    this.options.changed(this.session());
  }
  private operation<T>(
    scope: AbortSignal,
    run: (auth: Auth) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.any([this.signal, scope]);
    const pending = this.queue.then(() =>
      this.requests.run(signal, async () => {
        if (this.closed || signal.aborted) throw new Error("account.cancelled");
        if (!this.auth) throw new Error("account.notConfigured");
        this.mutating = true;
        try {
          return await run(this.auth);
        } catch (error) {
          if (signal.aborted) throw new Error("account.cancelled");
          throw accountFailure(error);
        } finally {
          this.mutating = false;
        }
      }),
    );
    this.queue = pending.catch(() => {});
    return pending;
  }
  private signedOut() {
    if (this.current) throw new Error("account.alreadySignedIn");
  }
  register(
    input: RegisterUserAccount,
    signal: AbortSignal,
  ): Promise<AccountSession> {
    return this.operation(signal, async (auth) => {
      this.signedOut();
      const value = z
        .object({ email, password, displayName: displayName.or(z.literal("")) })
        .strict()
        .parse(input);
      await this.options.ensureSecureStorage();
      const result = await auth.signUp({
        email: value.email,
        password: value.password,
        options: {
          data: {
            display_name: value.displayName || value.email.split("@")[0],
          },
        },
      });
      if (result.error) throw result.error;
      this.accept(result.data.session);
      return this.session();
    });
  }
  login(
    rawEmail: string,
    rawPassword: string,
    signal: AbortSignal,
  ): Promise<AccountSession> {
    return this.operation(signal, async (auth) => {
      this.signedOut();
      const value = {
        email: email.parse(rawEmail),
        password: z.string().min(1).max(200).parse(rawPassword),
      };
      await this.options.ensureSecureStorage();
      const result = await auth.signInWithPassword(value);
      if (result.error) throw result.error;
      this.accept(result.data.session);
      return this.session();
    });
  }
  verifyEmail(
    rawEmail: string,
    rawToken: string,
    signal: AbortSignal,
  ): Promise<AccountSession> {
    return this.operation(signal, async (auth) => {
      this.signedOut();
      await this.options.ensureSecureStorage();
      const result = await auth.verifyOtp({
        email: email.parse(rawEmail),
        token: token.parse(rawToken),
        type: "email",
      });
      if (result.error) throw result.error;
      this.accept(result.data.session);
      return this.session();
    });
  }
  resendVerification(rawEmail: string, signal: AbortSignal): Promise<void> {
    return this.operation(signal, async (auth) => {
      const result = await auth.resend({
        type: "signup",
        email: email.parse(rawEmail),
      });
      if (result.error) throw result.error;
    });
  }
  requestPasswordReset(rawEmail: string, signal: AbortSignal): Promise<void> {
    return this.operation(signal, async (auth) => {
      const result = await auth.resetPasswordForEmail(email.parse(rawEmail));
      if (result.error) throw result.error;
    });
  }
  completePasswordReset(
    rawEmail: string,
    rawToken: string,
    rawPassword: string,
    signal: AbortSignal,
  ): Promise<AccountSession> {
    return this.operation(signal, async (auth) => {
      const newPassword = password.parse(rawPassword);
      await this.options.ensureSecureStorage();
      const result = await auth.verifyOtp({
        email: email.parse(rawEmail),
        token: token.parse(rawToken),
        type: "recovery",
      });
      if (result.error) throw result.error;
      // Publish sign-in only after setting the new password, keeping the reset form mounted.
      const updated = await auth.updateUser({ password: newPassword });
      if (updated.error) {
        await auth.signOut({ scope: "local" });
        this.accept(null);
        throw updated.error;
      }
      this.current = publicUser(updated.data.user);
      this.notify();
      return this.session();
    });
  }
  loginOAuth(
    rawProvider: AccountLoginProvider,
    scope: AbortSignal,
  ): Promise<AccountSession> {
    return this.operation(scope, async (auth) => {
      this.signedOut();
      const provider = z.enum(["google", "github"]).parse(rawProvider);
      await this.refreshProviders();
      if (!this.providers.includes(provider))
        throw new Error("account.providerUnavailable");
      await this.options.ensureSecureStorage();
      const signal = AbortSignal.any([
        scope,
        this.signal,
        AbortSignal.timeout(120_000),
      ]);
      const callback = await oauthCallback(
        this.options.configuration!.callbackPort,
        signal,
      );
      try {
        const started = await auth.signInWithOAuth({
          provider,
          options: {
            redirectTo: callback.redirectTo,
            skipBrowserRedirect: true,
          },
        });
        if (started.error) throw started.error;
        const url = new URL(started.data.url);
        if (
          url.origin !== this.options.configuration!.url ||
          url.pathname !== "/auth/v1/authorize"
        )
          throw new Error("account.oauthFailed");
        signal.throwIfAborted();
        await this.options.openExternal(url.href, signal);
        const code = await callback.code;
        signal.throwIfAborted();
        const result = await this.requests.run(signal, () =>
          auth.exchangeCodeForSession(code),
        );
        if (result.error) throw result.error;
        this.accept(result.data.session);
        return this.session();
      } finally {
        await callback.close();
        await this.storage!.removeItem(`${this.storage!.key}-code-verifier`);
      }
    });
  }
  updateProfile(name: string, signal: AbortSignal): Promise<UserAccount> {
    return this.operation(signal, async (auth) => {
      this.requireUser();
      const result = await auth.updateUser({
        data: { display_name: displayName.parse(name) },
      });
      if (result.error) throw result.error;
      this.current = publicUser(result.data.user);
      this.notify();
      return this.current;
    });
  }
  setAvatar(avatar: string | null, signal: AbortSignal): Promise<UserAccount> {
    return this.operation(signal, async (auth) => {
      this.requireUser();
      if (avatar !== null && !publicAvatar(avatar))
        throw new Error("account.avatarTooLarge");
      const result = await auth.updateUser({ data: { yomni_avatar: avatar } });
      if (result.error) throw result.error;
      this.current = publicUser(result.data.user);
      this.notify();
      return this.current;
    });
  }
  changePassword(
    currentPassword: string,
    newPassword: string,
    signal: AbortSignal,
  ): Promise<void> {
    return this.operation(signal, async (auth) => {
      const user = this.requireUser();
      password.parse(newPassword);
      const verified = await auth.signInWithPassword({
        email: user.email,
        password: z.string().min(1).max(200).parse(currentPassword),
      });
      if (verified.error) throw verified.error;
      if (verified.data.user.id !== user.id)
        throw new Error("account.signInAgain");
      const result = await auth.updateUser({ password: newPassword });
      if (result.error) throw result.error;
      this.current = publicUser(result.data.user);
      this.notify();
    });
  }
  logout(signal: AbortSignal): Promise<void> {
    return this.operation(signal, async (auth) => {
      const result = await auth.signOut({ scope: "local" });
      // Network failure must still clear this device's credentials.
      if (result.error) await this.storage!.removeItem(this.storage!.key);
      this.accept(null);
    });
  }
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      this.closed = true;
      this.controller.abort();
      this.unsubscribe?.();
      await this.queue;
      await this.providerRefresh;
      await this.auth?.dispose();
      await this.storage?.close();
      this.current = null;
    })());
  }
}
