import { profilePathsFromElectron } from "../infrastructure/profile-paths";
import { yomniIdentity } from "../infrastructure/yomni-migration";
import type { DesktopPluginCapabilities } from "@yomni/contracts/desktop-entry";
import { join } from "node:path";
import { readJson, writeJson } from "../infrastructure/atomic-json";
import { rm } from "node:fs/promises";

/** Called by the generic uninstall flow after the owner's lifetime ends. */
export async function clearPluginLocalData(owner: string): Promise<void> {
  const { app, session } = await import("electron");
  const file = join(
    profilePathsFromElectron(app.getPath("userData")).pluginSecrets,
    encodeURIComponent(owner) + ".json",
  );
  await (secretWrites.get(file) ?? Promise.resolve()).catch(() => {});
  await rm(file, { force: true });
  const partition = session.fromPartition(`persist:plugin-web-${owner}`);
  await partition.clearStorageData();
  await partition.clearCache();
  await partition.clearAuthCache();
}
export function localData(
  owner: string,
  allowed: () => boolean,
  browser: () => boolean,
  permission: (permission: string) => boolean,
): NonNullable<DesktopPluginCapabilities["localData"]> {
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
  const secretFile = async () => {
    check();
    const { app } = await import("electron");
    return join(
      profilePathsFromElectron(app.getPath("userData")).pluginSecrets,
      encodeURIComponent(owner) + ".json",
    );
  };
  const secretKey = (key: string, access: string) => {
    check();
    if (!permission(access)) throw new Error("Storage permission unavailable");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(key))
      throw new Error("Invalid secret key");
  };
  return {
    hasSecret: async (key) => {
      secretKey(key, "yomni.storage.read");
      const records = await readJson<Record<string, string>>(
        await secretFile(),
        {},
      );
      check();
      return (
        Object.hasOwn(records, key) &&
        typeof records[key] === "string" &&
        !!records[key]
      );
    },
    getSecret: async (key) => {
      secretKey(key, "yomni.storage.read");
      const records = await readJson<Record<string, string>>(
        await secretFile(),
        {},
      );
      check();
      if (!Object.hasOwn(records, key)) return undefined;
      const secure = await encryption();
      try {
        const record = JSON.parse(
          secure.decryptString(Buffer.from(records[key]!, "base64")),
        );
        if (
          typeof record.owner !== "string" ||
          yomniIdentity(record.owner) !== owner ||
          typeof record.key !== "string" ||
          yomniIdentity(record.key) !== key ||
          typeof record.value !== "string"
        )
          throw new Error();
        check();
        return record.value;
      } catch {
        throw new Error("Secret unavailable; save it again");
      }
    },
    setSecret: async (key, value) => {
      secretKey(key, "yomni.storage.write");
      if (typeof value !== "string" || value.length > 65536)
        throw new Error("Invalid secret value");
      const secure = await encryption();
      const file = await secretFile();
      await updateSecrets(file, async (records) => {
        check();
        return {
          ...records,
          [key]: secure
            .encryptString(JSON.stringify({ owner, key, value }))
            .toString("base64"),
        };
      });
      check();
    },
    deleteSecret: async (key) => {
      secretKey(key, "yomni.storage.write");
      await updateSecrets(await secretFile(), async (records) => {
        check();
        delete records[key];
        return records;
      });
      check();
    },
    protect: async (text) => {
      secretKey("protected-data", "yomni.storage.write");
      const secure = await encryption();
      check();
      return secure
        .encryptString(JSON.stringify({ owner, text }))
        .toString("base64");
    },
    unprotect: async (ciphertext) => {
      secretKey("protected-data", "yomni.storage.read");
      const secure = await encryption();
      check();
      try {
        const value = JSON.parse(
          secure.decryptString(Buffer.from(ciphertext, "base64")),
        );
        if (
          typeof value.owner !== "string" ||
          yomniIdentity(value.owner) !== owner ||
          typeof value.text !== "string"
        )
          throw new Error();
        return value.text;
      } catch {
        throw new Error("Protected data unavailable");
      }
    },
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

const secretWrites = new Map<string, Promise<void>>();
function updateSecrets(
  file: string,
  update: (records: Record<string, string>) => Promise<Record<string, string>>,
) {
  const operation = (secretWrites.get(file) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const records = await readJson<Record<string, string>>(file, {});
      await writeJson(file, await update(records));
    });
  secretWrites.set(file, operation);
  void operation
    .finally(() => {
      if (secretWrites.get(file) === operation) secretWrites.delete(file);
    })
    .catch(() => {});
  return operation;
}
