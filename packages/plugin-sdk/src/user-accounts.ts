import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  AccountSession,
  AccountLoginProvider,
  RegisterUserAccount,
  UserAccount,
  UserAccountSessionSnapshot,
} from "@anypal/contracts/user-accounts";
export * from "@anypal/contracts/user-accounts";

/** Personal account operations. Tokens belong to the provider, never its callers. */
export class UserAccountsClient {
  constructor(
    private readonly handles: {
      readonly session: ServiceHandle;
      readonly authentication?: ServiceHandle;
    },
  ) {}
  private call<T>(
    method: string,
    input: unknown,
    scope?: ServiceCallScope,
  ): Promise<T> {
    const handle = this.handles.authentication;
    if (!handle) throw new Error("account.unavailable");
    return handle.call(method, input, scope) as Promise<T>;
  }
  session(scope?: ServiceCallScope): Promise<AccountSession> {
    return this.handles.session.call(
      "session",
      {},
      scope,
    ) as Promise<AccountSession>;
  }
  snapshot(scope?: ServiceCallScope): Promise<UserAccountSessionSnapshot> {
    return this.handles.session.call(
      "snapshot",
      {},
      scope,
    ) as Promise<UserAccountSessionSnapshot>;
  }
  changes(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<UserAccountSessionSnapshot> {
    return this.handles.session.subscribe(
      "changed",
      scope,
    ) as AsyncIterableIterator<UserAccountSessionSnapshot>;
  }
  register(
    input: RegisterUserAccount,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.call("register", input, scope);
  }
  login(
    email: string,
    password: string,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.call("login", { email, password }, scope);
  }
  loginOAuth(
    provider: AccountLoginProvider,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.call("loginOAuth", { provider }, scope);
  }
  verifyEmail(
    email: string,
    token: string,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.call("verifyEmail", { email, token }, scope);
  }
  resendVerification(email: string, scope?: ServiceCallScope): Promise<void> {
    return this.call("resendVerification", { email }, scope);
  }
  requestPasswordReset(email: string, scope?: ServiceCallScope): Promise<void> {
    return this.call("requestPasswordReset", { email }, scope);
  }
  completePasswordReset(
    email: string,
    token: string,
    password: string,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.call(
      "completePasswordReset",
      { email, token, password },
      scope,
    );
  }
  logout(scope?: ServiceCallScope): Promise<void> {
    return this.call("logout", {}, scope);
  }
  updateProfile(
    displayName: string,
    scope?: ServiceCallScope,
  ): Promise<UserAccount> {
    return this.call("updateProfile", { displayName }, scope);
  }
  setAvatar(
    bytes: Uint8Array | null,
    scope?: ServiceCallScope,
  ): Promise<UserAccount> {
    return this.call("setAvatar", { bytes }, scope);
  }
  changePassword(
    currentPassword: string,
    newPassword: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    return this.call("changePassword", { currentPassword, newPassword }, scope);
  }
}
