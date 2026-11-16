import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const state = vi.hoisted(() => ({
  root: "",
  directory: "",
  secure: true,
  decrypt: true,
  cleared: [] as string[],
}));
vi.mock("electron", () => ({
  app: { getPath: () => state.directory },
  safeStorage: {
    isEncryptionAvailable: () => state.secure,
    getSelectedStorageBackend: () => "dpapi",
    encryptString: (text: string) =>
      Buffer.from(text.split("").reverse().join("")),
    decryptString: (bytes: Buffer) => {
      if (!state.decrypt) throw new Error("secret-bearing codec error");
      return bytes.toString().split("").reverse().join("");
    },
  },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
  session: {
    fromPartition: (name: string) => ({
      clearStorageData: async () => {
        state.cleared.push(`${name}:storage`);
      },
      clearCache: async () => {
        state.cleared.push(`${name}:cache`);
      },
      clearAuthCache: async () => {
        state.cleared.push(`${name}:auth`);
      },
    }),
  },
}));
import {
  clearPluginLocalData,
  localData,
} from "../src/main/plugins/local-data";
import { profilePaths } from "../src/main/infrastructure/profile-paths";
beforeEach(async () => {
  state.root = await mkdtemp(join(tmpdir(), "yomni-plugin-secrets-"));
  state.directory = profilePaths(state.root).electron;
  await mkdir(state.directory, { recursive: true });
  state.secure = true;
  state.decrypt = true;
  state.cleared = [];
});
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true });
});
const api = (
  owner = "example.plugin",
  allowed = () => true,
  permission = (_permission: string) => true,
) => localData(owner, allowed, () => false, permission);
it("clears only one owner's credentials and persistent browser partition", async () => {
  await api().setSecret("key", "delete this");
  await api("another.plugin").setSecret("key", "keep this");
  await clearPluginLocalData("example.plugin");
  expect(await api().getSecret("key")).toBeUndefined();
  expect(await api("another.plugin").getSecret("key")).toBe("keep this");
  expect(state.cleared).toEqual([
    "persist:plugin-web-example.plugin:storage",
    "persist:plugin-web-example.plugin:cache",
    "persist:plugin-web-example.plugin:auth",
  ]);
});
it("isolates encrypted secrets by owner and supports concurrent writes and clear", async () => {
  const first = api();
  expect(await first.getSecret("key")).toBeUndefined();
  await Promise.all([
    first.setSecret("key", "test-secret"),
    first.setSecret("other", "second"),
  ]);
  expect(await first.getSecret("key")).toBe("test-secret");
  expect(await first.getSecret("other")).toBe("second");
  expect(await api("another.plugin").getSecret("key")).toBeUndefined();
  expect(
    await readFile(
      join(profilePaths(state.root).pluginSecrets, "example.plugin.json"),
      "utf8",
    ),
  ).not.toContain("test-secret");
  await first.deleteSecret("key");
  expect(await first.getSecret("key")).toBeUndefined();
});
it("keeps the same owner's secrets separate between Yomni profiles", async () => {
  const firstDirectory = state.directory;
  await api().setSecret("key", "first-profile-secret");
  const second = profilePaths(join(state.root, "second-profile"));
  await mkdir(second.electron, { recursive: true });
  state.directory = second.electron;
  expect(await api().getSecret("key")).toBeUndefined();
  await api().setSecret("key", "second-profile-secret");
  state.directory = firstDirectory;
  expect(await api().getSecret("key")).toBe("first-profile-secret");
  state.directory = second.electron;
  expect(await api().getSecret("key")).toBe("second-profile-secret");
});
it("requires OS encryption, active lifetime, valid keys and exact permissions", async () => {
  state.secure = false;
  await expect(api().setSecret("key", "secret")).rejects.toThrow(
    "secure storage",
  );
  await expect(
    api("example.plugin", () => false).getSecret("key"),
  ).rejects.toThrow("disabled");
  await expect(
    api(
      "example.plugin",
      () => true,
      () => false,
    ).setSecret("key", "secret"),
  ).rejects.toThrow("permission");
  await expect(api().setSecret("../key", "secret")).rejects.toThrow(
    "Invalid secret key",
  );
});
it("does not expose codec errors or allow another plugin to decrypt protected data", async () => {
  const first = api();
  await first.setSecret("key", "secret");
  const cipher = await first.protect("private");
  expect(await first.unprotect(cipher)).toBe("private");
  await expect(api("another.plugin").unprotect(cipher)).rejects.toThrow(
    "Protected data unavailable",
  );
  state.decrypt = false;
  await expect(first.getSecret("key")).rejects.toThrow("Secret unavailable");
});
