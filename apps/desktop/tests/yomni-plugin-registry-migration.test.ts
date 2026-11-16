import { expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { parsePluginPackage } from "@yomni/plugin-host";
import {
  migrateYomniProfile,
  pluginRegistryMigrationMarker,
} from "../src/main/infrastructure/yomni-migration";
import { manifestFingerprint } from "../src/main/plugins/grant-ledger";

function fixture(changedPermissions = false, reviewedCurrent = false) {
  const home = mkdtempSync(join(tmpdir(), "yomni-registry-upgrade-"));
  const root = join(home, ".yomni"),
    oldRoot = join(home, ".pal");
  const directory = join(root, "data/plugins");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(root, ".yomni-migration-v1.json"),
    JSON.stringify({ version: 1, source: oldRoot }),
  );
  const manifest = parsePluginPackage(
    {
      name: "@legacy/example",
      version: "1.0.0",
      type: "commonjs",
      exports: "./index.cjs",
      yomni: {
        id: "yomni.example",
        apiVersion: 1,
        runtime: "node",
        manifest: "./yomni-manifest.json",
      },
    },
    { title: "Example", permissions: [] },
  ).manifest;
  const oldManifest = JSON.parse(
    JSON.stringify(manifest).replace(/yomni/g, "pal"),
  );
  const receipt = {
    format: 3,
    id: manifest.id,
    packageName: "@legacy/example",
    version: "1.0.0",
    npmSha256: "a".repeat(64),
    manifest: changedPermissions
      ? { ...manifest, permissions: ["yomni.fs.write"] }
      : manifest,
  };
  const bytes = JSON.stringify(receipt, null, 2) + "\n";
  const digest = createHash("sha256").update(bytes).digest("hex");
  mkdirSync(join(directory, "market/installations", digest), {
    recursive: true,
  });
  writeFileSync(
    join(directory, "market/installations", digest, "receipt.json"),
    bytes,
  );
  const registry = {
    installed: [
      {
        id: "pal.example",
        directory: join(
          oldRoot,
          "data/plugins/market/installations",
          "b".repeat(64),
          "node_modules/@legacy/example",
        ),
        manifest: JSON.stringify(oldManifest),
        package: {
          packageName: "@legacy/example",
          version: "1.0.0",
          archiveSha256: "a".repeat(64),
          digest: "b".repeat(64),
        },
      },
    ],
    pendingCompositionDisable: ["pal.example"],
  };
  const original = JSON.stringify(registry);
  writeFileSync(join(directory, "plugins.json"), original);
  writeFileSync(
    join(directory, "plugins.json.grants.json"),
    JSON.stringify({
      granted: {
        "pal.example": manifestFingerprint(oldManifest),
        ...(reviewedCurrent ? { "yomni.example": "newer-user-decision" } : {}),
      },
    }),
  );
  return { home, root, directory, manifest, digest, original };
}

it("repairs the actual installed registry on a v1 profile and retains verified grants", () => {
  const f = fixture();
  expect(migrateYomniProfile(f.home)).toBe(f.root);
  const value = JSON.parse(
    readFileSync(join(f.directory, "plugins.json"), "utf8"),
  );
  expect(value.installed[0]).toMatchObject({
    id: "yomni.example",
    directory: join(
      f.directory,
      "market/installations",
      f.digest,
      "node_modules/@legacy/example",
    ),
    package: { digest: f.digest },
  });
  expect(JSON.parse(value.installed[0].manifest)).toEqual(f.manifest);
  expect(value.pendingCompositionDisable).toEqual(["yomni.example"]);
  const grants = JSON.parse(
    readFileSync(join(f.directory, "plugins.json.grants.json"), "utf8"),
  );
  expect(grants.granted["yomni.example"]).toBe(manifestFingerprint(f.manifest));
  expect(grants.granted).not.toHaveProperty("pal.example");
  const marker = JSON.parse(
    readFileSync(join(f.root, pluginRegistryMigrationMarker), "utf8"),
  );
  expect(
    readFileSync(join(f.directory, marker.backup, "plugins.json"), "utf8"),
  ).toBe(f.original);
  const after = readFileSync(join(f.directory, "plugins.json"), "utf8");
  migrateYomniProfile(f.home);
  expect(readFileSync(join(f.directory, "plugins.json"), "utf8")).toBe(after);
});

it("preserves a newer canonical user grant instead of replacing it with an old grant", () => {
  const f = fixture(false, true);
  migrateYomniProfile(f.home);
  expect(
    JSON.parse(
      readFileSync(join(f.directory, "plugins.json.grants.json"), "utf8"),
    ).granted["yomni.example"],
  ).toBe("newer-user-decision");
});

it("retains an explicit package pin when another prepared generation has the same archive", () => {
  const f = fixture();
  const installed = join(f.directory, "market/installations");
  const receipt = JSON.parse(
    readFileSync(join(installed, f.digest, "receipt.json"), "utf8"),
  );
  const other = JSON.stringify({
    ...receipt,
    blockedScripts: ["unreviewed-install-script"],
  });
  const digest = createHash("sha256").update(other).digest("hex");
  mkdirSync(join(installed, digest));
  writeFileSync(join(installed, digest, "receipt.json"), other);
  const registryFile = join(f.directory, "plugins.json");
  const registry = JSON.parse(readFileSync(registryFile, "utf8"));
  registry.installed[0].package.digest = f.digest;
  writeFileSync(registryFile, JSON.stringify(registry));
  migrateYomniProfile(f.home);
  expect(
    JSON.parse(readFileSync(registryFile, "utf8")).installed[0].package.digest,
  ).toBe(f.digest);
});

it("does not grant changed permissions or publish a partially validated registry", () => {
  const f = fixture(true);
  expect(() => migrateYomniProfile(f.home)).toThrow(/declarations changed/);
  expect(readFileSync(join(f.directory, "plugins.json"), "utf8")).toBe(
    f.original,
  );
  expect(existsSync(join(f.root, pluginRegistryMigrationMarker))).toBe(false);
});

it("resumes an interrupted metadata transaction without replacing a completed file", () => {
  const f = fixture();
  const registryFile = join(f.directory, "plugins.json");
  const grantsFile = join(f.directory, "plugins.json.grants.json");
  const beforeGrants = readFileSync(grantsFile, "utf8");
  const afterRegistry = JSON.stringify({ installed: [] });
  const afterGrants = JSON.stringify({ granted: {} });
  writeFileSync(registryFile, afterRegistry);
  writeFileSync(
    join(f.directory, ".yomni-registry-transaction.json"),
    JSON.stringify({
      backup: "registry-backup-interrupted",
      changes: [
        { name: "plugins.json", before: f.original, after: afterRegistry },
        {
          name: "plugins.json.grants.json",
          before: beforeGrants,
          after: afterGrants,
        },
      ],
    }),
  );
  migrateYomniProfile(f.home);
  expect(readFileSync(registryFile, "utf8")).toBe(afterRegistry);
  expect(readFileSync(grantsFile, "utf8")).toBe(afterGrants);
  expect(
    existsSync(join(f.directory, ".yomni-registry-transaction.json")),
  ).toBe(false);
});

it("stops rather than overwriting metadata changed after a transaction was prepared", () => {
  const f = fixture();
  const registryFile = join(f.directory, "plugins.json");
  const changed = JSON.stringify({ installed: [], userChanged: true });
  writeFileSync(registryFile, changed);
  writeFileSync(
    join(f.directory, ".yomni-registry-transaction.json"),
    JSON.stringify({
      backup: "registry-backup-interrupted",
      changes: [
        {
          name: "plugins.json",
          before: f.original,
          after: JSON.stringify({ installed: [] }),
        },
      ],
    }),
  );
  expect(() => migrateYomniProfile(f.home)).toThrow(/registry changed/);
  expect(readFileSync(registryFile, "utf8")).toBe(changed);
  expect(existsSync(join(f.root, pluginRegistryMigrationMarker))).toBe(false);
});
