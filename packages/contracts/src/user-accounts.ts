export type AccountLoginProvider = "google" | "github";

/** Public personal profile only. Credentials never cross this contract. */
export interface UserAccount {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly createdAt: string;
  readonly avatar?: string;
}
export interface AccountSession {
  readonly configured: boolean;
  readonly providers: readonly AccountLoginProvider[];
  readonly user: UserAccount | null;
}
export interface RegisterUserAccount {
  readonly email: string;
  readonly displayName: string;
  readonly password: string;
}
export const USER_ACCOUNTS_SESSION_CONTRACT = {
  contract: "yomni.user-accounts.session",
  apiVersion: 2,
} as const;
export const USER_ACCOUNTS_AUTHENTICATION_CONTRACT = {
  contract: "yomni.user-accounts.authentication",
  apiVersion: 2,
} as const;
export interface UserAccountSessionSnapshot {
  readonly revision: number;
  readonly session: AccountSession;
}
export interface UserAccountsApi {
  session(): Promise<AccountSession>;
  register(input: RegisterUserAccount): Promise<AccountSession>;
  login(email: string, password: string): Promise<AccountSession>;
  loginOAuth(provider: AccountLoginProvider): Promise<AccountSession>;
  verifyEmail(email: string, token: string): Promise<AccountSession>;
  resendVerification(email: string): Promise<void>;
  requestPasswordReset(email: string): Promise<void>;
  completePasswordReset(
    email: string,
    token: string,
    password: string,
  ): Promise<AccountSession>;
  updateProfile(displayName: string): Promise<UserAccount>;
  setAvatar(bytes: Uint8Array | null): Promise<UserAccount>;
  logout(): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
}
