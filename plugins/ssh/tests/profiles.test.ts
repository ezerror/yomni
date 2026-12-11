import { afterEach, expect, test } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, isAbsolute } from "node:path";
import { PluginRuntime } from "@yomni/plugin-host";
import {
  SSH_CATALOG,
  SSH_MANAGEMENT,
  SSH_OPERATIONS,
  SshClient,
  workspaceUri,
  remotePath,
} from "@yomni/plugin-sdk/ssh";
import { SECURE_STORAGE_CONTRACT } from "@yomni/contracts/secure-storage";
import { builtSource } from "../../../tools/test-fixtures/run-owner";
import { pluginCatalogFixture } from "./plugin-catalog-fixture";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-ssh-owner-"));
  const enabled = new Set([
    "yomni.ssh", "example.ui", "example.secure", pluginCatalogFixture.manifest.id,
  ]);
  const runtime = new PluginRuntime(
    [],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  cleanup.push(async () => {
    await runtime.close();
    const path = relative(tmpdir(), root);
    if (!path || path.startsWith("..") || isAbsolute(path))
      throw Error("Unexpected SSH test directory");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add(await builtSource("ssh"));
  runtime.add(pluginCatalogFixture);
  runtime.add({
    manifest: {
      id: "example.secure",
      name: "Secure storage",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.storage.read", "yomni.storage.write"],
      declarations: {},
      provides: { "example.secure.storage": SECURE_STORAGE_CONTRACT },
    },
    load: async () => ({
      activate: async () => ({
        services: {
          "example.secure.storage": {
            ...SECURE_STORAGE_CONTRACT,
            methods: {
              status: {
                requiredPermissions: ["yomni.storage.read"],
                call: async () => ({ available: true }),
              },
              encrypt: {
                requiredPermissions: ["yomni.storage.write"],
                call: async (raw) => ({
                  ciphertext: Buffer.from(
                    (raw as { value: string }).value,
                  ).toString("base64"),
                }),
              },
              decrypt: {
                requiredPermissions: ["yomni.storage.read"],
                call: async (raw) => ({
                  value: Buffer.from(
                    (raw as { ciphertext: string }).ciphertext,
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
  runtime.add({
    manifest: {
      id: "example.ui",
      name: "SSH UI",
      version: "1",
      apiVersion: 1,
      main: "test",
      permissions: ["yomni.ssh.read", "yomni.ssh.manage", "yomni.ssh.connect"],
      declarations: {},
      consumes: {
        catalog: { ...SSH_CATALOG, autoBind: true },
        management: { ...SSH_MANAGEMENT, autoBind: true },
        operations: { ...SSH_OPERATIONS, autoBind: true },
      },
    },
    load: async () => ({ activate: async () => ({}) }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((entry) => entry.state !== "active")
      .map((entry) => entry.error),
  ).toEqual([]);
  const client = () =>
    new SshClient({
      catalog: runtime.serviceHandle("example.ui", "catalog")!,
      management: runtime.serviceHandle("example.ui", "management")!,
      operations: runtime.serviceHandle("example.ui", "operations")!,
    });
  return { root, runtime, enabled, client };
}

test("owns projectless profiles and encrypts saved credentials through a normal secure-storage service", async () => {
  const f = await fixture();
  const saved = await f
    .client()
    .save({
      name: "Development",
      host: "127.0.0.1",
      port: 2222,
      username: "developer",
      authMethod: "password",
      secret: "not-plain-text",
      saveSecret: true,
    });
  expect(saved).toMatchObject({
    name: "Development",
    hasSavedSecret: true,
    status: "disconnected",
  });
  expect(saved).not.toHaveProperty("secret");
  expect(saved).not.toHaveProperty("encryptedSecret");
  const bytes = await readFile(
    join(f.root, "yomni.ssh", "connections.json"),
    "utf8",
  );
  expect(bytes).not.toContain("not-plain-text");
  const old = f.client();
  await f.runtime.reconcile(new Set(["example.secure"]));
  await expect(old.list()).rejects.toThrow();
  await f.runtime.reconcile(f.enabled);
  expect(await f.client().list()).toHaveLength(1);
  await f
    .client()
    .save(
      {
        name: "Renamed",
        host: "127.0.0.1",
        port: 2222,
        username: "developer",
        authMethod: "password",
      },
      saved.id,
    );
  expect((await f.client().list())[0]).toMatchObject({
    name: "Renamed",
    hasSavedSecret: true,
  });
  await f.client().remove(saved.id);
  expect(await f.client().list()).toEqual([]);
  expect(
    f.runtime.list().some((entry) => entry.manifest.id.includes("projects")),
  ).toBe(false);
});

test("canonical remote URI helpers stay browser-safe and share the Node workspace format", () => {
  expect(workspaceUri("profile", "/home/a/../user/project space/")).toBe(
    "ssh://profile/home/user/project%20space/",
  );
  expect(remotePath(workspaceUri("profile", "/项目/one%two"))).toEqual({
    profileId: "profile",
    path: "/项目/one%two",
  });
});
