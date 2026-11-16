import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  symlinkSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { parsePluginPackage } from "@yomni/plugin-host";
import {
  migrateYomniMetadata,
  migrateYomniProfile,
} from "../src/main/infrastructure/yomni-migration";

describe("Yomni profile upgrade", () => {
  it("copies pnpm directory links without keeping links to the old profile", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-junction-profile-"));
    const old = join(home, ".pal");
    mkdirSync(join(old, "runtime/package"), { recursive: true });
    writeFileSync(join(old, "runtime/package/value.txt"), "original");
    symlinkSync(
      join(old, "runtime/package"),
      join(old, "runtime/alias"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const current = migrateYomniProfile(home);
    expect(realpathSync(join(current, "runtime/alias"))).toBe(
      realpathSync(join(current, "runtime/package")),
    );
    expect(readFileSync(join(current, "runtime/alias/value.txt"), "utf8")).toBe(
      "original",
    );
  });
  it("keeps an already canonical explicit profile in place", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-current-profile-"));
    const profile = join(home, "custom");
    mkdirSync(profile);
    writeFileSync(
      join(profile, "config.json"),
      '{"pluginId":"yomni.filesystem"}',
    );
    const publish = () => {
      throw new Error("Must not swap an active canonical profile");
    };
    expect(migrateYomniProfile(home, profile, publish)).toBe(profile);
    expect(readdirSync(home)).toEqual(["custom"]);
  });

  it("migrates legacy storage metadata while preserving originals and a truncated final journal frame", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-owned-metadata-"));
    const old = join(home, ".pal");
    const storage = join(old, "plugin-storage/pal.example");
    mkdirSync(join(storage, "originals"), { recursive: true });
    const document = '{"id":"pal.user-document","body":"pal.example"}';
    writeFileSync(join(storage, "originals/document.json"), document);
    writeFileSync(
      join(storage, "settings.json"),
      '{"provider":"pal.example","messages":[{"id":"pal.user-message"}]}',
    );
    writeFileSync(
      join(old, "events.jsonl"),
      '{"owner":"pal.example"}\n{"partial":',
    );
    const current = migrateYomniProfile(home);
    expect(
      readFileSync(
        join(current, "plugin-storage/yomni.example/originals/document.json"),
        "utf8",
      ),
    ).toBe(document);
    expect(
      JSON.parse(
        readFileSync(
          join(current, "plugin-storage/yomni.example/settings.json"),
          "utf8",
        ),
      ),
    ).toEqual({
      provider: "yomni.example",
      messages: [{ id: "pal.user-message" }],
    });
    expect(readFileSync(join(current, "events.jsonl"), "utf8")).toBe(
      '{"owner":"yomni.example"}\n{"partial":',
    );
  });

  it("moves identifiers and owned paths without rewriting prose or encrypted data", () => {
    expect(
      migrateYomniMetadata(
        {
          plugins: { "pal.ssh": { enabled: true } },
          permissions: ["pal.fs.read"],
          executor: "pal.default-agent",
          path: "C:/profile/.pal/data/plugins/storage/pal.ssh/key",
          text: "pal.ssh and .pal are user text",
          content: { "pal.user-key": "pal.user-value" },
          ciphertext: "pal.opaque",
          palette: "pal",
          title: "PAL project",
        },
        ["C:/profile/.pal", "C:/profile/.yomni"],
      ),
    ).toEqual({
      plugins: { "yomni.ssh": { enabled: true } },
      permissions: ["yomni.fs.read"],
      executor: "yomni.default-agent",
      path: "C:/profile/.yomni/data/plugins/storage/yomni.ssh/key",
      text: "pal.ssh and .pal are user text",
      content: { "pal.user-key": "pal.user-value" },
      ciphertext: "pal.opaque",
      palette: "yomni",
      title: "PAL project",
    });
  });

  it("copies a default profile, retains original bytes, and is idempotent", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-upgrade-"));
    const old = join(home, ".pal"),
      store = join(old, "data/plugins/storage/pal.user-accounts");
    mkdirSync(store, { recursive: true });
    const encrypted = Buffer.from([0, 255, 4, 16]);
    writeFileSync(join(store, "secret.bin"), encrypted);
    writeFileSync(
      join(store, "pal-auth-test.json"),
      '{"ciphertext":"pal.unchanged"}',
    );
    const config =
      "profiles:\n  default:\n    plugins:\n      pal.ssh:\n        enabled: true\n";
    writeFileSync(join(old, "config.yml"), config);
    const target = migrateYomniProfile(home);
    expect(target).toBe(join(home, ".yomni"));
    expect(readFileSync(join(old, "config.yml"), "utf8")).toBe(config);
    expect(readFileSync(join(target, "config.yml"), "utf8")).toContain(
      "yomni.ssh",
    );
    const moved = join(target, "data/plugins/storage/yomni.user-accounts");
    expect(readFileSync(join(moved, "secret.bin"))).toEqual(encrypted);
    expect(
      JSON.parse(readFileSync(join(moved, "yomni-auth-test.json"), "utf8")),
    ).toEqual({ ciphertext: "pal.unchanged" });
    writeFileSync(join(target, "after-upgrade.txt"), "new data");
    expect(migrateYomniProfile(home)).toBe(target);
    expect(readFileSync(join(target, "after-upgrade.txt"), "utf8")).toBe(
      "new data",
    );
  });

  it("upgrades custom profiles in place with a recoverable original", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-custom-upgrade-"));
    const custom = join(home, "custom");
    mkdirSync(custom);
    writeFileSync(join(custom, "config.json"), '{"pluginId":"pal.filesystem"}');
    expect(migrateYomniProfile(home, custom)).toBe(custom);
    const backup = readdirSync(home).find((name) =>
      name.startsWith("custom.before-yomni-"),
    )!;
    expect(
      JSON.parse(readFileSync(join(home, backup, "config.json"), "utf8"))
        .pluginId,
    ).toBe("pal.filesystem");
    expect(
      JSON.parse(readFileSync(join(custom, "config.json"), "utf8")).pluginId,
    ).toBe("yomni.filesystem");
  });

  it("fails before publishing corrupt or colliding profiles", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-corrupt-upgrade-"));
    const old = join(home, ".pal");
    mkdirSync(old);
    writeFileSync(
      join(old, "config.json"),
      '{"pal.ssh":true,"yomni.ssh":false}',
    );
    expect(() => migrateYomniProfile(home)).toThrow(/Conflicting/);
    expect(readdirSync(home)).not.toContain(".yomni");
    expect(readFileSync(join(old, "config.json"), "utf8")).toContain(
      '"pal.ssh":true',
    );
  });

  it("upgrades installed package declarations and rebases the verified receipt pin", () => {
    const home = mkdtempSync(join(tmpdir(), "yomni-installed-upgrade-"));
    const old = join(home, ".pal");
    const pkg = {
      name: "@legacy/example",
      version: "1.0.0",
      type: "commonjs",
      exports: "./index.cjs",
      pal: {
        id: "pal.example",
        apiVersion: 1,
        runtime: "node",
        manifest: "./pal-manifest.json",
      },
    };
    const declaration = { title: "Example", permissions: [] };
    const receipt = {
      format: 3,
      id: "pal.example",
      packageName: pkg.name,
      version: pkg.version,
      manifest: { id: "pal.example" },
      links: [],
      npmSha256: "a".repeat(64),
    };
    const bytes = JSON.stringify(receipt, null, 2) + "\n";
    const digest = createHash("sha256").update(bytes).digest("hex");
    const installation = join(old, "data/plugins/market/installations", digest);
    const plugin = join(installation, "node_modules", pkg.name);
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify(pkg));
    writeFileSync(
      join(plugin, "pal-manifest.json"),
      JSON.stringify(declaration),
    );
    writeFileSync(join(plugin, "index.cjs"), 'exports.id = "pal.example";');
    writeFileSync(join(installation, "receipt.json"), bytes);
    writeFileSync(
      join(old, "config.json"),
      JSON.stringify({ plugins: { "pal.example": { digest } } }),
    );
    const root = migrateYomniProfile(home);
    const pin = JSON.parse(readFileSync(join(root, "config.json"), "utf8"))
      .plugins["yomni.example"].digest;
    expect(pin).not.toBe(digest);
    const moved = join(root, "data/plugins/market/installations", pin);
    const newReceipt = readFileSync(join(moved, "receipt.json"));
    expect(createHash("sha256").update(newReceipt).digest("hex")).toBe(pin);
    const newPkg = JSON.parse(
      readFileSync(
        join(moved, "node_modules", pkg.name, "package.json"),
        "utf8",
      ),
    );
    const newDeclaration = JSON.parse(
      readFileSync(
        join(moved, "node_modules", pkg.name, "yomni-manifest.json"),
        "utf8",
      ),
    );
    expect(parsePluginPackage(newPkg, newDeclaration).manifest.id).toBe(
      "yomni.example",
    );
    expect(readFileSync(join(plugin, "index.cjs"), "utf8")).toContain(
      "pal.example",
    );
  });
});
