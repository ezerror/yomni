import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { UserAccountService } from "../src/account-service";
import { AuthStorage } from "../src/auth-storage";
import { authConfiguration } from "../src/auth-configuration";
import { authBackend } from "./auth-fixture";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const signal = () => new AbortController().signal;
const codec = {
  encrypt: async (value: string) =>
    "sealed:" + Buffer.from(value).toString("base64"),
  decrypt: async (value: string) =>
    Buffer.from(value.slice(7), "base64").toString(),
};
async function fixture() {
  const root = join(process.cwd(), ".tmp");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "yomni-personal-auth-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const backend = authBackend();
  const changes = vi.fn();
  const ensureSecureStorage = vi.fn(async () => {});
  const openExternal = vi.fn(async () => {});
  const options = {
    directory,
    configuration: {
      url: "http://127.0.0.1:54321",
      publishableKey: "sb_publishable_fixture",
      callbackPort: 0,
    },
    codec,
    ensureSecureStorage,
    openExternal,
    signal: signal(),
    changed: changes,
    fetch: backend.fetch,
  };
  const service = new UserAccountService(options);
  cleanup.push(() => service.close());
  await service.initialize();
  return {
    directory,
    backend,
    service,
    options,
    changes,
    ensureSecureStorage,
    openExternal,
  };
}
it("accepts public configuration, normalizes the pasted Data API URL, and rejects server secrets", () => {
  expect(
    authConfiguration({
      supabaseUrl: "https://example.supabase.co/rest/v1/",
      supabasePublishableKey: "sb_publishable_example",
    })?.url,
  ).toBe("https://example.supabase.co");
  expect(authConfiguration({})).toBeNull();
  for (const [url, key] of [
    ["https://example.supabase.co", "sb_secret_do-not-ship"],
    ["https://example.supabase.co", "eyJhbGciOiJIUzI1NiJ9.service-role"],
    ["http://public.example.com", "sb_publishable_example"],
    ["https://user:pass@example.com", "sb_publishable_example"],
  ])
    expect(() =>
      authConfiguration({ supabaseUrl: url, supabasePublishableKey: key }),
    ).toThrow("account.invalidConfiguration");
});
it("uses Supabase for sign-in and returns only a personal profile", async () => {
  const f = await fixture();
  const result = await f.service.login(
    "person@example.com",
    "correct-password",
    signal(),
  );
  expect(result.user?.email).toBe("person@example.com");
  expect(result.user).not.toHaveProperty("role");
  expect(result.user).not.toHaveProperty("disabled");
  const encoded = JSON.stringify(result);
  expect(encoded).not.toMatch(
    /access_token|refresh_token|private-provider|password|app_metadata/,
  );
  expect(f.changes).toHaveBeenCalled();
});
it("stores only an OS-encrypted Supabase session and validates it with the server after restart", async () => {
  const f = await fixture();
  await f.service.login("person@example.com", "correct-password", signal());
  const file = (await readdir(f.directory)).find((name) =>
    name.endsWith(".json"),
  )!;
  const saved = await readFile(join(f.directory, file), "utf8");
  expect(saved).toContain("sealed:");
  expect(saved).not.toMatch(/private-refresh|person@example|access_token/);
  const plain = await codec.decrypt(JSON.parse(saved).ciphertext);
  expect(plain).not.toContain("private-provider-token");
  await f.service.close();
  const restarted = new UserAccountService(f.options);
  cleanup.push(() => restarted.close());
  await restarted.initialize();
  expect(restarted.session().user?.email).toBe("person@example.com");
  expect(f.backend.requests.some((r) => r.url.pathname.endsWith("/user"))).toBe(
    true,
  );
});
it("does not trust a revoked cached user on restart", async () => {
  const f = await fixture();
  await f.service.login("person@example.com", "correct-password", signal());
  await f.service.close();
  f.backend.revoke();
  const restarted = new UserAccountService(f.options);
  cleanup.push(() => restarted.close());
  await restarted.initialize();
  expect(restarted.session().user).toBeNull();
});
it("requires secure storage before sending a password or starting browser sign-in", async () => {
  const f = await fixture();
  f.ensureSecureStorage.mockRejectedValue(
    new Error("account.secureStorageUnavailable"),
  );
  await expect(
    f.service.login("person@example.com", "correct-password", signal()),
  ).rejects.toThrow("account.secureStorageUnavailable");
  expect(
    f.backend.requests.filter((r) => r.url.pathname.endsWith("/token")),
  ).toHaveLength(0);
  expect(f.openExternal).not.toHaveBeenCalled();
});
it("requires email verification and does not save the registration password", async () => {
  const f = await fixture();
  expect(
    (
      await f.service.register(
        {
          email: "person@example.com",
          displayName: "My name",
          password: "correct-password",
        },
        signal(),
      )
    ).user,
  ).toBeNull();
  expect(
    (await f.service.verifyEmail("person@example.com", "123456", signal())).user
      ?.email,
  ).toBe("person@example.com");
  expect(
    f.backend.requests.find((r) => r.url.pathname.endsWith("/verify"))?.body
      .type,
  ).toBe("email");
});
it("maps invalid credentials, expired codes and unexpected provider details to safe errors", async () => {
  const f = await fixture();
  await expect(
    f.service.login("person@example.com", "wrong-password", signal()),
  ).rejects.toThrow("account.invalidCredentials");
  await expect(
    f.service.verifyEmail("person@example.com", "654321", signal()),
  ).rejects.toThrow("account.invalidCode");
  f.backend.fail("unexpected_internal_error");
  await expect(
    f.service.login("person@example.com", "correct-password", signal()),
  ).rejects.toThrow("account.failed");
});
it("updates only the signed-in person's display name and avatar", async () => {
  const f = await fixture();
  await expect(f.service.updateProfile("New name", signal())).rejects.toThrow(
    "account.signInAgain",
  );
  await f.service.login("person@example.com", "correct-password", signal());
  expect(
    (await f.service.updateProfile("New name", signal())).displayName,
  ).toBe("New name");
  expect(
    (await f.service.setAvatar("data:image/png;base64,aGVsbG8=", signal()))
      .avatar,
  ).toContain("data:image/png;");
  expect((await f.service.setAvatar(null, signal())).avatar).toBeUndefined();
});
it("changes a password only after reauthenticating the current person", async () => {
  const f = await fixture();
  await f.service.login("person@example.com", "correct-password", signal());
  await expect(
    f.service.changePassword("wrong-password", "new-password-123", signal()),
  ).rejects.toThrow("account.invalidCredentials");
  expect(
    f.backend.requests.filter((r) => r.body.password === "new-password-123"),
  ).toHaveLength(0);
  await f.service.changePassword(
    "correct-password",
    "new-password-123",
    signal(),
  );
  expect(
    f.backend.requests.filter((r) => r.body.password === "new-password-123"),
  ).toHaveLength(1);
});
it("resets a password using a recovery code and publishes sign-in after the update", async () => {
  const f = await fixture();
  await f.service.requestPasswordReset("person@example.com", signal());
  f.changes.mockClear();
  const result = await f.service.completePasswordReset(
    "person@example.com",
    "123456",
    "new-password-123",
    signal(),
  );
  expect(result.user?.email).toBe("person@example.com");
  expect(f.changes).toHaveBeenCalledTimes(1);
  expect(
    f.backend.requests.find((r) => r.url.pathname.endsWith("/verify"))?.body
      .type,
  ).toBe("recovery");
});
it("signs out on this device and clears persisted credentials even if revocation fails", async () => {
  const f = await fixture();
  await f.service.login("person@example.com", "correct-password", signal());
  f.backend.fail("unexpected_internal_error");
  await f.service.logout(signal());
  expect(f.service.session().user).toBeNull();
  const file = (await readdir(f.directory)).find((name) =>
    name.endsWith(".json"),
  )!;
  expect(
    JSON.parse(await readFile(join(f.directory, file), "utf8")).ciphertext,
  ).toBeNull();
});
it("keeps PKCE verifiers in memory, partitions sessions by backend, and never falls back to plaintext", async () => {
  const f = await fixture();
  const storage = new AuthStorage(
    f.directory,
    "https://one.example.com",
    codec,
  );
  await storage.setItem(storage.key + "-code-verifier", "private-verifier");
  expect(await storage.getItem(storage.key + "-code-verifier")).toBe(
    "private-verifier",
  );
  expect((await readdir(f.directory)).length).toBe(0);
  expect(
    new AuthStorage(f.directory, "https://two.example.com", codec).key,
  ).not.toBe(storage.key);
  const bad = new AuthStorage(f.directory, "https://one.example.com", {
    ...codec,
    encrypt: async () => {
      throw new Error("locked");
    },
  });
  await expect(
    bad.setItem(bad.key, '{"access_token":"private"}'),
  ).rejects.toThrow("locked");
  expect((await readdir(f.directory)).length).toBe(0);
  await storage.close();
  expect(await storage.getItem(storage.key + "-code-verifier")).toBeNull();
});
it("cancels browser sign-in and releases its callback listener without accepting a late result", async () => {
  const f = await fixture();
  let opened!: (url: string) => void;
  const browser = new Promise<string>((resolve) => {
    opened = resolve;
  });
  f.openExternal.mockImplementation(async (url?: string) => {
    opened(url!);
  });
  const controller = new AbortController();
  const pending = f.service.loginOAuth("google", controller.signal);
  const failure = expect(pending).rejects.toThrow("account.cancelled");
  const authorization = new URL(await browser);
  expect(authorization.searchParams.get("code_challenge_method")).toBe("s256");
  const redirect = authorization.searchParams.get("redirect_to")!;
  controller.abort();
  await failure;
  expect(f.service.session().user).toBeNull();
  expect(f.backend.requests.filter((r) => r.body.auth_code)).toHaveLength(0);
  await expect(fetch(redirect + "?code=late")).rejects.toThrow();
});

it("exchanges the browser callback with the SDK's private PKCE verifier and removes it after sign-in", async () => {
  const f = await fixture();
  let authorization: URL | undefined;
  f.openExternal.mockImplementation(async (value?: string) => {
    authorization = new URL(value!);
    const response = await fetch(
      authorization.searchParams.get("redirect_to")! + "?code=one-time-code",
    );
    expect(response.status).toBe(200);
  });
  const result = await f.service.loginOAuth("github", signal());
  expect(result.user?.email).toBe("person@example.com");
  expect(authorization?.searchParams.get("provider")).toBe("github");
  const exchange = f.backend.requests.find(
    (request) => request.body.auth_code === "one-time-code",
  )!;
  expect(exchange.url.searchParams.get("grant_type")).toBe("pkce");
  expect(typeof exchange.body.code_verifier).toBe("string");
  const { createHash } = await import("node:crypto");
  expect(
    createHash("sha256")
      .update(String(exchange.body.code_verifier))
      .digest("base64url"),
  ).toBe(authorization?.searchParams.get("code_challenge"));
  expect(JSON.stringify(result)).not.toContain(
    String(exchange.body.code_verifier),
  );
});
