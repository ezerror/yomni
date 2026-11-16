import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PluginContext } from "@yomni/contracts/plugin";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@yomni/plugin-host";
import { SECURE_STORAGE_CONTRACT } from "@yomni/contracts/secure-storage";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
} from "@yomni/contracts/user-accounts";
import { UserAccountsClient } from "@yomni/plugin-sdk/user-accounts";
import { activate } from "../src/index";
import { authBackend } from "./auth-fixture";
import pkg from "../package.json";
import declaration from "../yomni-manifest.json";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});
async function fixture(authentication = true) {
  const root = join(process.cwd(), ".tmp");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "personal-account-owner-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const backend = authBackend();
  vi.stubGlobal("fetch", backend.fetch);
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(directory, owner),
  );
  cleanup.push(() => runtime.close());
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.secure-storage",
      name: "Secure storage",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      declarations: {},
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      provides: { "example.secure-storage.codec": SECURE_STORAGE_CONTRACT },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.secure-storage.codec": {
            ...SECURE_STORAGE_CONTRACT,
            methods: {
              status: {
                requiredPermissions: ["yomni.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["yomni.storage.write"],
                call: async (input) => ({
                  ciphertext:
                    "sealed:" +
                    Buffer.from((input as { value: string }).value).toString(
                      "base64",
                    ),
                }),
              },
              decrypt: {
                requiredPermissions: ["yomni.storage.read"],
                call: async (input) => ({
                  value: Buffer.from(
                    (input as { ciphertext: string }).ciphertext.slice(7),
                    "base64",
                  ).toString(),
                }),
              },
            },
          },
        },
      }),
    }),
  });
  const manifest = parsePluginPackage(pkg, declaration).manifest;
  runtime.add({ manifest, load: async () => ({ activate }) });
  let context!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.account-ui",
      name: "Personal account UI",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      declarations: {},
      permissions: [
        "yomni.user-accounts.read",
        ...(authentication ? ["yomni.user-accounts.authenticate"] : []),
      ],
      consumes: {
        session: { ...USER_ACCOUNTS_SESSION_CONTRACT, autoBind: true },
        ...(authentication
          ? {
              authentication: {
                ...USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
                autoBind: true,
              },
            }
          : {}),
      },
    }),
    load: async () => ({
      activate: async (host) => {
        context = host;
      },
    }),
  });
  await runtime.reconcile(
    new Set(["example.secure-storage", manifest.id, "example.account-ui"]),
  );
  expect(
    runtime
      .list()
      .filter((entry) => entry.state === "error")
      .map((entry) => entry.error),
  ).toEqual([]);
  const client = new UserAccountsClient({
    session: context.services!.session!,
    ...(authentication
      ? { authentication: context.services!.authentication! }
      : {}),
  });
  return { runtime, client, context, backend, manifest };
}
it("routes personal authentication through public v2 services and emits sanitized session snapshots", async () => {
  const f = await fixture();
  const controller = new AbortController();
  const changes = f.client.changes({ signal: controller.signal });
  const next = changes.next();
  cleanup.push(async () => {
    controller.abort();
    await changes.return?.();
  });
  expect((await f.client.session()).user).toBeNull();
  const result = await f.client.login("person@example.com", "correct-password");
  expect(result.user?.email).toBe("person@example.com");
  expect((await next).value).toMatchObject({
    session: { user: { email: "person@example.com" } },
  });
  expect(JSON.stringify(result)).not.toMatch(
    /private-refresh|access_token|role|password/,
  );
  expect(f.manifest.provides).not.toHaveProperty(
    "yomni.user-accounts.management",
  );
  expect(f.manifest.permissions).not.toContain("yomni.user-accounts.manage");
  await f.client.logout();
  expect((await f.client.session()).user).toBeNull();
});
it("does not grant authentication to a session-only consumer", async () => {
  const f = await fixture(false);
  expect((await f.client.session()).configured).toBe(true);
  expect(() =>
    f.client.login("person@example.com", "correct-password"),
  ).toThrow("account.unavailable");
  expect(
    f.backend.requests.filter((request) =>
      request.url.pathname.endsWith("/token"),
    ),
  ).toHaveLength(0);
});
it("reads fresh local snapshots without forcing OAuth discovery on every query", async () => {
  const f = await fixture();
  await f.client.login("person@example.com", "correct-password");
  const settingsRequests = () =>
    f.backend.requests.filter((request) =>
      request.url.pathname.endsWith("/settings"),
    );
  expect(settingsRequests()).toHaveLength(1);
  expect((await f.client.snapshot()).session.user?.email).toBe(
    "person@example.com",
  );
  expect((await f.client.snapshot()).session.user?.email).toBe(
    "person@example.com",
  );
  expect(settingsRequests()).toHaveLength(1);
});

it("returns identity while a single slow provider refresh runs and publishes its result", async () => {
  const f = await fixture();
  await f.client.login("person@example.com", "correct-password");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
  let release!: () => void;
  const pending = new Promise<Response>((resolve) => {
    release = () =>
      resolve(
        new Response(
          JSON.stringify({ external: { github: true, google: false } }),
          {
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
  });
  const fetcher = vi.mocked(f.backend.fetch);
  fetcher.mockImplementationOnce(() => pending);
  const before = fetcher.mock.calls.length;
  const controller = new AbortController();
  const changes = f.client.changes({ signal: controller.signal });
  const next = changes.next();
  let result: Awaited<ReturnType<typeof f.client.session>>[] | undefined;
  const refreshing = f.client.session();
  const reads = Promise.all([
    f.client.snapshot().then((value) => value.session),
    f.client.snapshot().then((value) => value.session),
    f.client.snapshot().then((value) => value.session),
  ]).then((value) => {
    result = value;
  });
  try {
    await vi.waitFor(() => expect(result).toBeDefined(), { timeout: 500 });
    expect(
      result!.every((value) => value.user?.email === "person@example.com"),
    ).toBe(true);
    expect(result![0]!.providers).toEqual(["google", "github"]);
    expect(fetcher.mock.calls.length - before).toBe(1);
    release();
    expect((await next).value).toMatchObject({
      session: { providers: ["github"] },
    });
    expect((await refreshing).providers).toEqual(["github"]);
    expect((await f.client.snapshot()).session.providers).toEqual(["github"]);
    await reads;
  } finally {
    release();
    controller.abort();
    await changes.return?.();
    clock.mockRestore();
  }
});
it("rejects caller-supplied user IDs and role assignments instead of turning them into privileged updates", async () => {
  const f = await fixture();
  await f.client.login("person@example.com", "correct-password");
  await expect(
    f.context.services!.authentication!.call("updateProfile", {
      displayName: "Changed",
      id: "another-person",
      role: "admin",
    }),
  ).rejects.toThrow("account.invalidInput");
  await expect(
    f.context.services!.authentication!.call("create", {}),
  ).rejects.toThrow();
});
