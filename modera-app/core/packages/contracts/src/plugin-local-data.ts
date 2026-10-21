/** Backend-only data services. Never exposed to remote pages or model tools. */
export interface PluginLocalDataApi {
  /** Backend-only, owner-isolated OS-encrypted secrets. */
  hasSecret(key: string): Promise<boolean>;
  getSecret(key: string): Promise<string | undefined>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  protect(text: string): Promise<string>;
  unprotect(ciphertext: string): Promise<string>;
  cookies(): Promise<readonly { name: string; domain: string }[]>;
  setCookie(cookie: {
    url: string;
    name: string;
    value: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    expirationDate?: number;
    sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
  }): Promise<void>;
}
