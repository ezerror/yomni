import type { PluginContext } from "@modera/contracts";
export function localData(
  owner: string,
  allowed: () => boolean,
  browser: () => boolean,
): NonNullable<PluginContext["localData"]> {
  const check = () => {
    if (!allowed()) throw new Error("Local data capability disabled");
  };
  const encryption = async () => {
    check();
    const { safeStorage } = await import("electron");
    if (
      !safeStorage.isEncryptionAvailable() ||
      safeStorage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw new Error("OS secure storage unavailable");
    return safeStorage;
  };
  const cookies = async () => {
    check();
    if (!browser()) throw new Error("Browser control permission required");
    const { session } = await import("electron");
    return session.fromPartition(`persist:plugin-web-${owner}`).cookies;
  };
  return {
    protect: async (text) =>
      (await encryption()).encryptString(text).toString("base64"),
    unprotect: async (ciphertext) =>
      (await encryption()).decryptString(Buffer.from(ciphertext, "base64")),
    cookies: async () =>
      (await (await cookies()).get({})).map(({ name, domain }) => ({
        name,
        domain: domain ?? "",
      })),
    setCookie: async (cookie) => {
      const store = await cookies();
      await store.set(cookie);
      await store.flushStore();
    },
  };
}
