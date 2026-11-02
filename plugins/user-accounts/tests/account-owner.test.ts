import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { PluginContext } from "@anypal/contracts/plugin";
import {
  PluginRuntime,
  parsePluginManifest,
  parsePluginPackage,
} from "@anypal/plugin-host";
import { SECURE_STORAGE_CONTRACT } from "@anypal/contracts/secure-storage";
import { IMAGE_CODEC_CONTRACT } from "@anypal/contracts/image-codec";
import {
  USER_ACCOUNTS_SESSION_CONTRACT,
  USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
  USER_ACCOUNTS_MANAGEMENT_CONTRACT,
} from "@anypal/contracts/user-accounts";
import { UserAccountsClient } from "@anypal/plugin-sdk/user-accounts";
import pkg from "../package.json";
import declaration from "../pal-manifest.json";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const administrator = {
  username: "owner",
  displayName: "Owner",
  password: "owner-password-123",
};
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6F7sAAAAASUVORK5CYII=",
    "base64",
  ),
);

async function fixture(root?: string, platform = true) {
  const directory =
    root ?? (await mkdtemp(join(tmpdir(), "pal-account-owner-")));
  if (!root)
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const runtime = new PluginRuntime(
    [],
    () => true,
    async (owner) => join(directory, owner),
  );
  cleanup.push(() => runtime.close());
  const encrypted = vi.fn(
    (value: string) => "sealed:" + Buffer.from(value).toString("base64"),
  );
  const decrypted = vi.fn((value: string) =>
    Buffer.from(value.slice(7), "base64").toString(),
  );
  const transformed = vi.fn(async (input: unknown) => {
    expect(input).toEqual({
      bytes: png,
      width: 256,
      height: 256,
      fit: "cover",
      format: "png",
    });
    return { bytes: png, mime: "image/png" };
  });
  if (platform)
    runtime.add({
      manifest: parsePluginManifest({
        id: "example.platform",
        name: "Platform",
        version: "1.0.0",
        apiVersion: 1,
        main: "fixture",
        declarations: {},
        permissions: ["pal.storage.read", "pal.storage.write", "pal.fs.read"],
        provides: {
          "example.platform.codec": SECURE_STORAGE_CONTRACT,
          "example.platform.images": IMAGE_CODEC_CONTRACT,
        },
      }),
      load: async () => ({
        activate: async () => ({
          services: {
            "example.platform.codec": {
              ...SECURE_STORAGE_CONTRACT,
              methods: {
                encrypt: {
                  requiredPermissions: ["pal.storage.write"],
                  call: async (input) => ({
                    ciphertext: encrypted((input as { value: string }).value),
                  }),
                },
                decrypt: {
                  requiredPermissions: ["pal.storage.read"],
                  call: async (input) => ({
                    value: decrypted(
                      (input as { ciphertext: string }).ciphertext,
                    ),
                  }),
                },
              },
            },
            "example.platform.images": {
              ...IMAGE_CODEC_CONTRACT,
              methods: {
                transform: {
                  requiredPermissions: ["pal.fs.read"],
                  call: transformed,
                },
              },
            },
          },
        }),
      }),
    });
  const manifest = parsePluginPackage(pkg, declaration).manifest;
  const require = createRequire(import.meta.url);
  const entry = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
  runtime.add({
    manifest,
    load: async () => {
      delete require.cache[require.resolve(entry)];
      return require(entry);
    },
  });
  let context!: PluginContext;
  runtime.add({
    manifest: parsePluginManifest({
      id: "example.account-ui",
      name: "Account UI",
      apiVersion: 1,
      version: "1.0.0",
      main: "fixture",
      declarations: {},
      permissions: [
        "pal.user-accounts.read",
        "pal.user-accounts.authenticate",
        "pal.user-accounts.manage",
      ],
      consumes: {
        session: { ...USER_ACCOUNTS_SESSION_CONTRACT, autoBind: true },
        authentication: {
          ...USER_ACCOUNTS_AUTHENTICATION_CONTRACT,
          autoBind: true,
        },
        management: { ...USER_ACCOUNTS_MANAGEMENT_CONTRACT, autoBind: true },
      },
    }),
    load: async () => ({
      activate: async (host) => {
        context = host;
      },
    }),
  });
  await runtime.reconcile(
    new Set([
      ...(platform ? ["example.platform"] : []),
      manifest.id,
      "example.account-ui",
    ]),
  );
  expect(
    runtime
      .list()
      .filter((entry) => entry.state === "error")
      .map((entry) => ({ id: entry.manifest.id, error: entry.error })),
  ).toEqual([]);
  const client = new UserAccountsClient({
    session: context.services!.session!,
    authentication: context.services!.authentication!,
    management: context.services!.management!,
  });
  return {
    root: directory,
    runtime,
    client,
    encrypted,
    decrypted,
    transformed,
    restart: async () => {
      await runtime.close();
      return fixture(directory, platform);
    },
  };
}

it("owns local authentication, profile updates and byte-only avatar conversion through public services", async () => {
  const f = await fixture();
  expect(await f.client.session()).toEqual({ setupRequired: true, user: null });
  const session = await f.client.setup(administrator);
  expect(session.user).toMatchObject({ username: "owner", role: "admin" });
  const member = await f.client.create({
    username: "member",
    displayName: "Member",
    password: "member-password-123",
    role: "user",
  });
  expect(await f.client.list()).toHaveLength(2);
  await f.client.update(member.id, {
    displayName: "Updated member",
    role: "user",
    disabled: false,
  });
  expect((await f.client.setAvatar(png)).avatar).toBe(
    "data:image/png;base64," + Buffer.from(png).toString("base64"),
  );
  expect(f.transformed).toHaveBeenCalledOnce();
  expect((await f.client.setAvatar(null)).avatar).toBeUndefined();
  const controller = new AbortController();
  const changes = f.client.changes({ signal: controller.signal });
  const next = changes.next();
  await f.client.logout();
  expect((await next).value?.session.user).toBeNull();
  controller.abort();
  await changes.return?.();
  expect(
    (await f.client.login(member.username, "member-password-123")).user
      ?.displayName,
  ).toBe("Updated member");
});

it("restores remembered sessions through the optional codec owner and also runs headlessly", async () => {
  const f = await fixture();
  await f.client.setup(administrator);
  expect(f.encrypted).toHaveBeenCalledOnce();
  const restarted = await f.restart();
  expect((await restarted.client.session()).user?.username).toBe("owner");
  expect(restarted.decrypted).toHaveBeenCalledOnce();
  await restarted.client.logout();
  const signedOut = await restarted.restart();
  expect((await signedOut.client.session()).user).toBeNull();
  const headless = await fixture(undefined, false);
  expect((await headless.client.setup(administrator)).user?.username).toBe(
    "owner",
  );
  const cold = await headless.restart();
  expect(
    (await cold.client.login("owner", administrator.password)).user?.username,
  ).toBe("owner");
});
