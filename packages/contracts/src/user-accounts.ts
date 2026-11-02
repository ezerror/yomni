export type UserRole = "admin" | "user";

export interface UserAccount {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly disabled: boolean;
  readonly createdAt: string;
  readonly avatar?: string;
}

export interface AccountSession {
  readonly setupRequired: boolean;
  readonly user: UserAccount | null;
}

export interface CreateUserAccount {
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
  readonly role: UserRole;
}

export const USER_ACCOUNTS_SESSION_CONTRACT = {
  contract: "pal.user-accounts.session",
  apiVersion: 1,
} as const;
export const USER_ACCOUNTS_AUTHENTICATION_CONTRACT = {
  contract: "pal.user-accounts.authentication",
  apiVersion: 1,
} as const;
export const USER_ACCOUNTS_MANAGEMENT_CONTRACT = {
  contract: "pal.user-accounts.management",
  apiVersion: 1,
} as const;
export interface UserAccountSessionSnapshot {
  readonly revision: number;
  readonly session: AccountSession;
}
export interface UserAccountPatch {
  readonly displayName: string;
  readonly role: UserRole;
  readonly disabled: boolean;
}

export interface UserAccountsApi {
  closeLogin(): Promise<void>;
  chooseAvatar(): Promise<UserAccount | null>;
  removeAvatar(): Promise<UserAccount>;
  session(): Promise<AccountSession>;
  setup(input: Omit<CreateUserAccount, "role">): Promise<AccountSession>;
  login(username: string, password: string): Promise<AccountSession>;
  logout(): Promise<void>;
  list(): Promise<readonly UserAccount[]>;
  create(input: CreateUserAccount): Promise<UserAccount>;
  update(
    id: string,
    patch: { displayName: string; role: UserRole; disabled: boolean },
  ): Promise<UserAccount>;
  resetPassword(id: string, password: string): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  onChanged(listener: (session: AccountSession) => void): () => void;
}
