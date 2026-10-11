import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const state = vi.hoisted(() => ({
  directory: "",
  secure: true,
  decrypt: true,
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
}));
import { localData } from "../apps/desktop/src/main/plugins/local-data";
it("routes CLI independently of secure API credentials and never falls back to API", async () => {
  state.secure = false;
  const generate = vi.fn(async () => ({ kind: "generated-image" }));
  const api = localData(
    "modera.imagegen",
    () => true,
    () => false,
    () => true,
    undefined,
    {
      connections: async () => [
        { id: "codex", name: "CLI account", models: ["cli-model"] },
      ],
      generate,
    },
  ).imagegen!;
  expect(await api.status()).toMatchObject({ connections: [{ id: "codex" }] });
  const input = {
    prompt: "dog",
    model: "gpt-image-1.5",
    provider: "codex-cli",
    connectionId: "codex",
  };
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  expect(await api.generate(input, context)).toEqual({
    kind: "generated-image",
  });
  expect(generate).toHaveBeenCalledExactlyOnceWith(input, context);
  generate.mockRejectedValueOnce(new Error("CLI quota exceeded"));
  await expect(api.generate(input, context)).rejects.toThrow(
    "CLI quota exceeded",
  );
  expect(generate).toHaveBeenCalledTimes(2);
});
beforeEach(async () => {
  state.directory = await mkdtemp(join(tmpdir(), "modera-image-key-"));
  state.secure = true;
  state.decrypt = true;
});
afterEach(async () => {
  await rm(state.directory, { recursive: true, force: true });
});
it("keeps keys encrypted and returns only configured state, supports clear", async () => {
  const api = localData(
    "modera.imagegen",
    () => true,
    () => false,
  ).imagegen!;
  expect(await api.status()).toEqual({ configured: false });
  await api.save("test-secret-image-key");
  expect(
    await readFile(join(state.directory, "image-credentials.json"), "utf8"),
  ).not.toContain("test-secret-image-key");
  expect(await api.status()).toEqual({ configured: true });
  await api.clear();
  expect(await api.status()).toEqual({ configured: false });
});
it("requires secure storage, correct owner, active lifetime and operation permissions", async () => {
  expect(
    localData(
      "other.plugin",
      () => true,
      () => false,
    ).imagegen,
  ).toBeUndefined();
  const api = localData(
    "modera.imagegen",
    () => true,
    () => false,
  ).imagegen!;
  state.secure = false;
  await expect(api.save("secret")).rejects.toThrow("secure storage");
  await expect(
    localData(
      "modera.imagegen",
      () => false,
      () => false,
    ).imagegen!.status(),
  ).rejects.toThrow("disabled");
  await expect(
    api.generate(
      { prompt: "test", model: "gpt-image-1.5" },
      { sessionId: "s", runId: "r", signal: new AbortController().signal },
    ),
  ).rejects.toThrow("permissions");
});
it("missing or unreadable credentials fail actionably without exposing codec errors", async () => {
  const api = localData(
    "modera.imagegen",
    () => true,
    () => false,
    () => true,
  ).imagegen!;
  const context = {
    sessionId: "s",
    runId: "r",
    signal: new AbortController().signal,
  };
  await expect(
    api.generate({ prompt: "test", model: "gpt-image-1.5" }, context),
  ).rejects.toThrow("NOT_CONFIGURED");
  await api.save("secret");
  state.decrypt = false;
  await expect(
    api.generate({ prompt: "test", model: "gpt-image-1.5" }, context),
  ).rejects.toThrow("IMAGE_CREDENTIAL_UNAVAILABLE");
});
