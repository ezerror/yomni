import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  AccountSession,
  CreateUserAccount,
  UserAccount,
  UserAccountPatch,
  UserAccountSessionSnapshot,
} from "@anypal/contracts/user-accounts";
export * from "@anypal/contracts/user-accounts";

/** Public data operations only. Window decisions and file picking belong to the frontend application. */
export class UserAccountsClient {
  constructor(
    private readonly handles: {
      readonly session: ServiceHandle;
      readonly authentication?: ServiceHandle;
      readonly management?: ServiceHandle;
    },
  ) {}
  private handle(alias: keyof UserAccountsClient["handles"]): ServiceHandle {
    const handle = this.handles[alias];
    if (!handle)
      throw new Error(
        "Enable the account provider and grant its required operation permissions before continuing",
      );
    return handle;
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
  setup(
    input: Omit<CreateUserAccount, "role">,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.handle("authentication").call(
      "setup",
      input,
      scope,
    ) as Promise<AccountSession>;
  }
  login(
    username: string,
    password: string,
    scope?: ServiceCallScope,
  ): Promise<AccountSession> {
    return this.handle("authentication").call(
      "login",
      { username, password },
      scope,
    ) as Promise<AccountSession>;
  }
  async logout(scope?: ServiceCallScope): Promise<void> {
    await this.handle("authentication").call("logout", {}, scope);
  }
  setAvatar(
    bytes: Uint8Array | null,
    scope?: ServiceCallScope,
  ): Promise<UserAccount> {
    return this.handle("authentication").call(
      "setAvatar",
      { bytes },
      scope,
    ) as Promise<UserAccount>;
  }
  async changePassword(
    currentPassword: string,
    newPassword: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.handle("authentication").call(
      "changePassword",
      { currentPassword, newPassword },
      scope,
    );
  }
  list(scope?: ServiceCallScope): Promise<readonly UserAccount[]> {
    return this.handle("management").call("list", {}, scope) as Promise<
      readonly UserAccount[]
    >;
  }
  create(
    input: CreateUserAccount,
    scope?: ServiceCallScope,
  ): Promise<UserAccount> {
    return this.handle("management").call(
      "create",
      input,
      scope,
    ) as Promise<UserAccount>;
  }
  update(
    id: string,
    patch: UserAccountPatch,
    scope?: ServiceCallScope,
  ): Promise<UserAccount> {
    return this.handle("management").call(
      "update",
      { id, patch },
      scope,
    ) as Promise<UserAccount>;
  }
  async resetPassword(
    id: string,
    password: string,
    scope?: ServiceCallScope,
  ): Promise<void> {
    await this.handle("management").call(
      "resetPassword",
      { id, password },
      scope,
    );
  }
}
