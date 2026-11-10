import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PluginContext } from "@anypal/contracts/plugin";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@anypal/plugin-host";
import { SECURE_STORAGE_CONTRACT } from "@anypal/contracts/secure-storage";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
} from "@anypal/contracts/user-accounts";
import { UserAccountsClient } from "@anypal/plugin-sdk/user-accounts";
import { activate } from "../src/index";
import { authBackend } from "./auth-fixture";
import pkg from "../package.json";
import declaration from "../pal-manifest.json";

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
      permissions: ["pal.storage.read", "pal.storage.write"],
      provides: { "example.secure-storage.codec": SECURE_STORAGE_CONTRACT },
    }),
    load: async () => ({
      activate: async () => ({
        services: {
          "example.secure-storage.codec": {
            ...SECURE_STORAGE_CONTRACT,
            methods: {
              status: {
                requiredPermissions: ["pal.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["pal.storage.write"],
                call: async (input) => ({
                  ciphertext:
                    "sealed:" +
                    Buffer.from((input as { value: string }).value).toString(
                      "base64",
                    ),
                }),
              },
              decrypt: {
                requiredPermissions: ["pal.storage.read"],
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
        "pal.user-accounts.read",
        ...(authentication ? ["pal.user-accounts.authenticate"] : []),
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
    "pal.user-accounts.management",
  );
  expect(f.manifest.permissions).not.toContain("pal.user-accounts.manage");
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
