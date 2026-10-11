/** Backend-only data services. Never exposed to remote pages or model tools. */
export interface PluginLocalDataApi {
  /** OpenAI image credentials stay inside the desktop host. */
  imagegen?: {
    status(): Promise<{
      configured: boolean;
      connections?: readonly {
        id: string;
        name: string;
        models: readonly string[];
      }[];
    }>;
    save(key: string): Promise<void>;
    clear(): Promise<void>;
    generate(
      input: {
        prompt: string;
        model: string;
        provider?: string;
        connectionId?: string;
        cliModel?: string;
        size?: string;
        quality?: string;
        references?: readonly string[];
      },
      context: import("./plugins").ToolContext,
    ): Promise<unknown>;
  };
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
