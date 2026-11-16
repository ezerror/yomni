import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  readlinkSync,
  unlinkSync,
  symlinkSync,
  openSync,
  closeSync,
} from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { parsePluginPackage, parsePluginManifest } from "@yomni/plugin-host";
import { isDeepStrictEqual } from "node:util";
import { manifestFingerprint } from "../plugins/grant-ledger";

const marker = ".yomni-migration-v1.json";
export const pluginRegistryMigrationMarker = ".yomni-plugin-registry-v2.json";
const contentFields = new Set([
  "text",
  "content",
  "body",
  "markdown",
  "prompt",
  "systemPrompt",
  "description",
  "title",
  "name",
  "label",
  "filename",
  "ciphertext",
  "secret",
  "password",
  "token",
  "messages",
  "appendMessages",
  "document",
  "documents",
  "canvas",
  "nodes",
  "blocks",
  "cells",
]);
const identityFields =
  /^(?:id|owner|ownerId|pluginId|provider|providers|providerId|executor|executorId|contract|permission|permissions|slot|slots|tool|toolId|tools|service|serviceId|kind|type|source|sourceId|frontend|command|commands|binding|bindings|selected|active|defaultAgent|agentId|lightThemeId|darkThemeId|palette|preset|key|manifest|extension|extensions|capabilities|requires|grants|plugins|members|enabled|disabled|references|removedBundled|pendingConfigCleanup|pendingDataCleanup|pendingGrantRevocation|pendingCompositionDisable|bundleSelections)$/i;

/** Used only at the upgrade boundary. Current contracts never emit PAL identities. */
export function yomniIdentity(value: string): string {
  return value
    .replace(/(^|[|:]|\["|,")pal\./g, "$1yomni.")
    .replace(/^@pal(?:-plugin)?\//, "@yomni/")
    .replace(/\.pal\.tgz$/, ".yomni.tgz")
    .replace(/pal-manifest\.json$/, "yomni-manifest.json");
}

/** Structured metadata only: never replace user prose, encrypted records or document bytes. */
export function migrateYomniMetadata(
  value: unknown,
  roots: readonly [string, string],
  field = "",
  preferExisting = false,
): unknown {
  if (contentFields.has(field)) return value;
  if (typeof value === "string") {
    if (
      value === roots[0] ||
      value.startsWith(roots[0] + "/") ||
      value.startsWith(roots[0] + "\\")
    )
      return (
        roots[1] +
        value.slice(roots[0].length).replace(/([/\\])pal\./g, "$1yomni.")
      );
    if (identityFields.test(field)) {
      if (value === "pal" && /palette|preset|ThemeId/.test(field))
        return "yomni";
      return yomniIdentity(value);
    }
    return value;
  }
  if (Array.isArray(value))
    return value.map((item) =>
      migrateYomniMetadata(item, roots, field, preferExisting),
    );
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const result: Record<string, unknown> = Object.create(null);
  for (const [key, item] of entries) {
    const nextKey = yomniIdentity(key);
    if (preferExisting && nextKey !== key && Object.hasOwn(value, nextKey))
      continue;
    if (Object.hasOwn(result, nextKey))
      throw new Error("Conflicting old and new Yomni metadata keys");
    result[nextKey] = migrateYomniMetadata(
      item,
      roots,
      key.startsWith("pal.") ? field : key,
      preferExisting,
    );
  }
  return result;
}

function files(root: string): string[] {
  const output: string[] = [];
  const visit = (path: string) => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory())
      for (const name of readdirSync(path)) visit(join(path, name));
    else if (info.isFile()) output.push(path);
  };
  visit(root);
  return output;
}
const opaqueResources =
  /(?:^|[\\/])(?:node_modules|site-packages|vendor|workspaces?|worktrees|resources|models|runtime|originals|attachments|assets|documents|backups|cache)(?:[\\/]|$)/;

function snapshot(root: string): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        files(root).map((file) => {
          const stat = statSync(file);
          return [relative(root, file), stat.size, stat.mtimeMs];
        }),
      ),
    )
    .digest("hex");
}

function copyProfile(source: string, stage: string) {
  const copy = (file: string) => {
    const name = relative(source, file);
    // pnpm's project registry contains disposable links to removed staging trees.
    // Keep it in the original backup; the new profile rebuilds its own cache.
    if (
      /^data[/\\]plugins[/\\]market[/\\]installations[/\\]cache(?:[/\\]|$)/.test(
        name,
      )
    )
      return;
    if (
      /^(?:runtime[/\\]electron[/\\])?(?:SingletonLock|SingletonSocket|SingletonCookie|lockfile)$/.test(
        name,
      )
    )
      return;
    const destination = join(stage, name);
    const info = lstatSync(file);
    if (info.isSymbolicLink()) {
      const target = resolve(dirname(file), readlinkSync(file));
      const offset = relative(source, target);
      const internal = !/^\.\.(?:[/\\]|$)/.test(offset) && !isAbsolute(offset);
      const rebased = internal ? join(stage, offset) : target;
      // pnpm uses directory junctions on Windows. Recreating them as file symlinks
      // would unnecessarily require administrator/developer-mode privileges.
      symlinkSync(
        rebased,
        destination,
        statSync(file).isDirectory()
          ? process.platform === "win32"
            ? "junction"
            : "dir"
          : "file",
      );
    } else if (info.isDirectory()) {
      mkdirSync(destination);
      for (const child of readdirSync(file)) copy(join(file, child));
    } else if (info.isFile())
      cpSync(file, destination, { errorOnExist: true, force: false });
  };
  copy(source);
}

function rebaseLinks(root: string, source: string, destination = root) {
  const links: { file: string; target: string; kind: "dir" | "file" }[] = [];
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(file);
        if (!isAbsolute(target)) continue;
        const inside = relative(source, resolve(target));
        if (inside.startsWith("..") || isAbsolute(inside)) continue;
        const localTarget = join(destination, inside);
        const kind = statSync(target).isDirectory() ? "dir" : "file";
        links.push({ file, target: localTarget, kind });
      } else if (entry.isDirectory()) visit(file);
    }
  };
  visit(root);
  // Resolve all kinds before changing any link: another link can point through it.
  for (const { file, target, kind } of links) {
    unlinkSync(file);
    symlinkSync(
      process.platform === "win32" && kind === "dir"
        ? target
        : relative(dirname(file), target),
      file,
      process.platform === "win32" && kind === "dir" ? "junction" : kind,
    );
  }
}

/** Upgrade installed plugin-owned code, then rebuild the receipt hash used by configuration pins. */
function migrateInstallations(stage: string): Map<string, string> {
  const hashes = new Map<string, string>();
  const market = join(stage, "data/plugins/market/installations");
  if (!existsSync(market)) return hashes;
  for (const entry of readdirSync(market, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    const installation = join(market, entry.name),
      receiptFile = join(installation, "receipt.json");
    const bytes = readFileSync(receiptFile);
    if (createHash("sha256").update(bytes).digest("hex") !== entry.name)
      throw new Error(
        "The installed plugin receipt changed; restore it before upgrading Yomni",
      );
    const receipt = JSON.parse(bytes.toString("utf8"));
    if (!receipt.id?.startsWith("pal.")) continue;
    const root = realpathSync(
      join(installation, "node_modules", receipt.packageName),
    );
    const inside = relative(stage, root);
    if (inside.startsWith("..") || isAbsolute(inside))
      throw new Error("Plugin installation points outside the migration copy");
    for (const file of files(root)) {
      if (
        /[\\/]node_modules[\\/]/.test(relative(root, file)) ||
        !/\.(?:[cm]?js|json|css|html|ya?ml)$/.test(file)
      )
        continue;
      const text = readFileSync(file, "utf8");
      const converted = text
        .replace(/\bpal\b|pal(?=[A-Z_])/g, "yomni")
        .replace(/Pal(?=[A-Z_]|\b)/g, "Yomni")
        .replace(/\bPAL\b/g, "Yomni");
      if (converted !== text) writeFileSync(file, converted);
      const filename = file.replace(
        /([\\/])pal-manifest\.json$/,
        "$1yomni-manifest.json",
      );
      if (filename !== file) renameSync(file, filename);
    }
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    // The npm package locator describes the original verified installation, not the runtime plugin identity.
    pkg.name = receipt.packageName;
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify(pkg, null, 2) + "\n",
    );
    const declaration = JSON.parse(
      readFileSync(join(root, pkg.yomni.manifest), "utf8"),
    );
    const inspected = parsePluginPackage(pkg, declaration);
    receipt.id = inspected.manifest.id;
    receipt.manifest = inspected.manifest;
    const updated = JSON.stringify(receipt, null, 2) + "\n";
    const hash = createHash("sha256").update(updated).digest("hex");
    writeFileSync(receiptFile, updated);
    rebaseLinks(installation, installation, join(market, hash));
    renameSync(installation, join(market, hash));
    hashes.set(entry.name, hash);
  }
  return hashes;
}

function migrateRevisions(stage: string, hashes: Map<string, string>) {
  const root = join(stage, "data/plugins/revisions");
  if (!existsSync(root)) return;
  const digest = (directory: string) =>
    createHash("sha256")
      .update(
        JSON.stringify(
          Object.fromEntries(
            files(directory)
              .map((file) => [
                relative(directory, file).replaceAll("\\", "/"),
                readFileSync(file, "utf8"),
              ])
              .sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0)),
          ),
        ),
      )
      .digest("hex");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name),
      recordFile = join(directory, "revision.json");
    if (!existsSync(recordFile)) continue;
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    if (!record.pluginId?.startsWith("pal.")) continue;
    for (const [folder, field] of [
      ["source", "sourceDigest"],
      ["artifact", "artifactDigest"],
    ]) {
      const tree = join(directory, folder!);
      if (!record[field!] || !existsSync(tree)) continue;
      if (digest(tree) !== record[field!])
        throw new Error(
          "A plugin revision changed; restore its pinned bytes before upgrading Yomni",
        );
      for (const file of files(tree)) {
        if (/\.(?:[cm]?[jt]sx?|json|css|html|ya?ml)$/.test(file)) {
          const text = readFileSync(file, "utf8")
            .replace(/\bpal\b|pal(?=[A-Z_])/g, "yomni")
            .replace(/Pal(?=[A-Z_]|\b)/g, "Yomni");
          writeFileSync(file, text);
        }
        if (file.endsWith("pal-manifest.json"))
          renameSync(
            file,
            file.replace(/pal-manifest\.json$/, "yomni-manifest.json"),
          );
      }
      const updated = digest(tree);
      hashes.set(record[field!], updated);
      record[field!] = updated;
    }
    record.pluginId = yomniIdentity(record.pluginId);
    writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");
  }
}

function renameIdentityDirectories(root: string) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) renameIdentityDirectories(path);
    const name = entry.name
      .replace(/^pal\./, "yomni.")
      .replace(/^pal-auth-/, "yomni-auth-")
      .replace(/^\.pal-install\.json$/, ".yomni-install.json")
      .replace(/^plugin-web-pal\./, "plugin-web-yomni.");
    if (name !== entry.name) {
      const destination = join(root, name);
      if (existsSync(destination))
        throw new Error("Conflicting old and new Yomni storage directories");
      renameSync(path, destination);
    }
  }
}

/** Upgrade the host's authoritative installed registry, including profiles already upgraded by v1. */
export function migrateYomniPluginRegistry(
  root: string,
  previousRoot: string,
  destination = root,
  generations: ReadonlyMap<string, string> = new Map(),
) {
  const completed = join(root, pluginRegistryMigrationMarker);
  if (existsSync(completed)) return;
  const directory = join(root, "data/plugins");
  if (!existsSync(directory)) {
    writeFileSync(completed, JSON.stringify({ version: 2, fresh: true }));
    return;
  }
  if (
    lstatSync(directory).isSymbolicLink() ||
    realpathSync(directory) !== resolve(directory)
  ) {
    throw new Error(
      "Move linked plugin metadata into the profile before upgrading its registry",
    );
  }
  const journalFile = join(directory, ".yomni-registry-transaction.json");
  type Change = { name: string; before: string; after: string };
  let transaction: { backup: string; changes: Change[] };
  if (existsSync(journalFile)) {
    transaction = JSON.parse(readFileSync(journalFile, "utf8"));
  } else {
    const names = readdirSync(directory).filter(
      (name) =>
        name.endsWith(".json") && lstatSync(join(directory, name)).isFile(),
    );
    const before = new Map(
      names.map((name) => [name, readFileSync(join(directory, name), "utf8")]),
    );
    const next = new Map<string, any>(
      [...before].map(([name, text]) => [
        name,
        migrateYomniMetadata(
          JSON.parse(text),
          [previousRoot, destination],
          "",
          true,
        ),
      ]),
    );
    const oldRegistry = JSON.parse(
      before.get("plugins.json") ?? '{"installed":[]}',
    );
    const registry = next.get("plugins.json");
    const oldGrants =
      JSON.parse(before.get("plugins.json.grants.json") ?? '{"granted":{}}')
        .granted ?? {};
    const grants = next.get("plugins.json.grants.json")?.granted;
    const installations = join(directory, "market/installations");
    const receipts = existsSync(installations)
      ? readdirSync(installations)
          .filter((name) => /^[a-f0-9]{64}$/.test(name))
          .map((digest) => {
            const text = readFileSync(
              join(installations, digest, "receipt.json"),
            );
            if (createHash("sha256").update(text).digest("hex") !== digest)
              throw new Error(
                "Installed receipt integrity mismatch during registry upgrade",
              );
            return { digest, receipt: JSON.parse(text.toString("utf8")) };
          })
      : [];
    for (let index = 0; index < (oldRegistry.installed ?? []).length; index++) {
      const old = oldRegistry.installed[index],
        current = registry.installed[index];
      const oldManifest = JSON.parse(old.manifest);
      if (!old.package) {
        current.manifest = JSON.stringify(
          migrateYomniMetadata(oldManifest, [previousRoot, destination]),
        );
        continue;
      }
      const candidates = receipts.filter(
        ({ receipt }) =>
          receipt.id === yomniIdentity(old.id) &&
          receipt.packageName === old.package.packageName &&
          receipt.version === old.package.version &&
          receipt.npmSha256 === old.package.archiveSha256,
      );
      const pinned = generations.get(old.package.digest) ?? old.package.digest;
      const exact = candidates.filter(
        (candidate) => candidate.digest === pinned,
      );
      const matches = exact.length ? exact : candidates;
      if (matches.length !== 1)
        throw new Error(
          "Cannot uniquely match the retained installed package during Yomni registry upgrade",
        );
      const { digest, receipt } = matches[0]!;
      const renamed = JSON.stringify(oldManifest)
        .replace(/\bpal\b|pal(?=[A-Z_])/g, "yomni")
        .replace(/Pal(?=[A-Z_]|\b)/g, "Yomni")
        .replace(/\bPAL\b/g, "Yomni");
      if (
        !isDeepStrictEqual(
          JSON.parse(JSON.stringify(parsePluginManifest(JSON.parse(renamed)))),
          receipt.manifest,
        )
      )
        throw new Error(
          "Installed declarations changed beyond the Yomni identity upgrade; the original registry was preserved",
        );
      current.id = receipt.id;
      current.directory = join(
        destination,
        "data/plugins/market/installations",
        digest,
        "node_modules",
        receipt.packageName,
      );
      current.manifest = JSON.stringify(receipt.manifest);
      current.package.digest = digest;
      if (
        grants &&
        (current.id === old.id || !Object.hasOwn(oldGrants, current.id)) &&
        oldGrants[old.id] === manifestFingerprint(oldManifest) &&
        !(oldRegistry.pendingGrantRevocation ?? []).includes(old.id)
      ) {
        grants[current.id] = manifestFingerprint(receipt.manifest);
      }
    }
    const changes = [...before].flatMap(([name, text]) => {
      const value = next.get(name);
      return isDeepStrictEqual(JSON.parse(text), value)
        ? []
        : [
            {
              name,
              before: text,
              after: JSON.stringify(value, null, 2) + "\n",
            },
          ];
    });
    const backup = "registry-backup-" + randomUUID();
    mkdirSync(join(directory, backup));
    for (const change of changes)
      writeFileSync(join(directory, backup, change.name), change.before, {
        flag: "wx",
      });
    transaction = { backup, changes };
    writeFileSync(journalFile, JSON.stringify(transaction), { flag: "wx" });
  }
  for (const change of transaction.changes) {
    if (
      change.name !== change.name.split(/[/\\]/).pop() ||
      !change.name.endsWith(".json")
    )
      throw new Error("Invalid Yomni registry transaction target");
    const file = join(directory, change.name),
      current = readFileSync(file, "utf8");
    if (current !== change.before && current !== change.after)
      throw new Error(
        "Plugin registry changed during upgrade; close other instances and retry",
      );
  }
  for (const change of transaction.changes) {
    const file = join(directory, change.name);
    if (readFileSync(file, "utf8") === change.after) continue;
    const temporary = file + ".pending-" + randomUUID();
    writeFileSync(temporary, change.after, { flag: "wx" });
    renameSync(temporary, file);
  }
  writeFileSync(
    completed,
    JSON.stringify({
      version: 2,
      backup: transaction.backup,
      completedAt: new Date().toISOString(),
    }),
  );
  unlinkSync(journalFile);
}

function transformProfile(stage: string, source: string, destination: string) {
  const roots = [source, destination] as const;
  rebaseLinks(stage, source);
  const hashes = migrateInstallations(stage);
  migrateRevisions(stage, hashes);
  const pins = (value: unknown): unknown => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(pins);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
          key,
          /^(?:digest|generation|sourceDigest|artifactDigest)$/.test(key) &&
          typeof child === "string"
            ? (hashes.get(child) ?? child)
            : pins(child),
        ]),
      );
    return value;
  };
  const targets = [stage, join(stage, "data")];
  for (const base of targets) {
    if (!existsSync(base)) continue;
    const candidates = readdirSync(base, { withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) => join(base, item.name));
    const marketMetadata = join(base, "plugins/market");
    if (existsSync(marketMetadata))
      candidates.push(
        ...readdirSync(marketMetadata, { withFileTypes: true })
          .filter((item) => item.isFile())
          .map((item) => join(marketMetadata, item.name)),
      );
    for (const directory of [
      "settings",
      "state",
      "configuration",
      "plugins/storage",
      "plugins/secrets",
      "plugins/market/history",
      "plugin-storage",
      "accounts",
      "projects",
      "assistants",
      "sessions",
      "events",
      "conversations",
      "runs",
    ])
      if (existsSync(join(base, directory)))
        candidates.push(...files(join(base, directory)));
    for (const file of new Set(candidates)) {
      if (!/\.(?:json|jsonl|ya?ml)$/.test(file)) continue;
      // Runtime/model environments and copied user workspaces are not application metadata.
      if (opaqueResources.test(relative(stage, file))) continue;
      const original = readFileSync(file, "utf8");
      let next: string;
      if (/\.jsonl$/.test(file)) {
        const lines = original.split("\n");
        next = lines
          .map((line, index) => {
            if (!line.trim()) return line;
            let value: unknown;
            try {
              value = JSON.parse(line);
            } catch (error) {
              if (index === lines.length - 1 && !original.endsWith("\n"))
                return line;
              throw error;
            }
            return JSON.stringify(migrateYomniMetadata(value, roots));
          })
          .join("\n");
      } else if (/\.ya?ml$/.test(file)) {
        next = stringify(pins(migrateYomniMetadata(parse(original), roots)));
      } else {
        next =
          JSON.stringify(
            pins(migrateYomniMetadata(JSON.parse(original), roots)),
            null,
            2,
          ) + "\n";
      }
      if (next !== original) writeFileSync(file, next);
    }
  }
  for (const directory of [
    "data/plugins/storage",
    "data/plugins/secrets",
    "data/plugins/market/history",
    "plugin-storage",
    "skills",
    "runtime/electron/Partitions",
    "Partitions",
  ])
    if (existsSync(join(stage, directory)))
      renameIdentityDirectories(join(stage, directory));
  migrateYomniPluginRegistry(stage, source, destination, hashes);
}

/** Copy, verify the source stayed unchanged, then atomically publish. The original is retained. */
function performProfileMigration(
  home: string,
  explicit?: string,
  beforePublish?: () => void,
): string {
  const destination = resolve(explicit || join(home, ".yomni"));
  const oldDefault = join(home, ".pal");
  if (existsSync(join(destination, marker))) {
    const previous = JSON.parse(
      readFileSync(join(destination, marker), "utf8"),
    );
    migrateYomniPluginRegistry(destination, previous.source ?? destination);
    return destination;
  }
  const populated =
    existsSync(destination) && readdirSync(destination).length > 0;
  const source = populated
    ? destination
    : !explicit && existsSync(oldDefault)
      ? oldDefault
      : undefined;
  if (!source) {
    mkdirSync(destination, { recursive: true });
    writeFileSync(
      join(destination, marker),
      JSON.stringify({ version: 1, fresh: true }),
    );
    migrateYomniPluginRegistry(destination, destination);
    return destination;
  }
  if (source === destination) {
    let legacy = false;
    for (const file of files(source)) {
      const name = relative(source, file);
      if (/(?:^|[/\\])(?:pal\.|pal-auth-|plugin-web-pal\.)/.test(name)) {
        legacy = true;
        break;
      }
      if (!/\.(?:json|ya?ml)$/.test(file) || opaqueResources.test(name))
        continue;
      const text = readFileSync(file, "utf8");
      const value = /\.ya?ml$/.test(file) ? parse(text) : JSON.parse(text);
      if (
        JSON.stringify(value) !==
        JSON.stringify(migrateYomniMetadata(value, [source, source]))
      ) {
        legacy = true;
        break;
      }
    }
    if (!legacy) {
      writeFileSync(
        join(destination, marker),
        JSON.stringify({ version: 1, source, unchanged: true }),
      );
      migrateYomniPluginRegistry(destination, destination);
      return destination;
    }
  }
  if (
    lstatSync(source).isSymbolicLink() ||
    realpathSync(dirname(source)) !== resolve(dirname(source))
  )
    throw new Error(
      "Move the linked profile to a regular directory before upgrading Yomni",
    );
  const stage = join(dirname(destination), `.yomni-migrating-${randomUUID()}`);
  const before = snapshot(source);
  copyProfile(source, stage);
  transformProfile(stage, source, destination);
  if (snapshot(source) !== before)
    throw new Error(
      "Close the other application using this profile, then restart Yomni to finish the upgrade",
    );
  rebaseLinks(stage, stage, destination);
  const backup =
    source === destination
      ? `${destination}.before-yomni-${randomUUID()}`
      : source;
  writeFileSync(
    join(stage, marker),
    JSON.stringify({
      version: 1,
      source,
      backup,
      completedAt: new Date().toISOString(),
    }),
  );
  beforePublish?.();
  if (existsSync(destination)) {
    if (!populated)
      renameSync(destination, `${destination}.empty-${randomUUID()}`);
    else renameSync(destination, backup);
  }
  try {
    renameSync(stage, destination);
  } catch (error) {
    if (populated && !existsSync(destination)) renameSync(backup, destination);
    throw error;
  }
  return destination;
}

export function migrateYomniProfile(
  home: string,
  explicit?: string,
  beforePublish?: () => void,
): string {
  const destination = resolve(explicit || join(home, ".yomni"));
  if (
    existsSync(join(destination, marker)) &&
    existsSync(join(destination, pluginRegistryMigrationMarker))
  )
    return destination;
  mkdirSync(dirname(destination), { recursive: true });
  const lock = destination + ".migration.lock";
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 1)
      throw new Error(
        "Check the interrupted Yomni migration lock before restarting",
      );
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") alive = false;
    }
    if (alive)
      throw new Error(
        "Another Yomni instance is upgrading this profile; wait for it to finish",
      );
    unlinkSync(lock);
  }
  const handle = openSync(lock, "wx");
  try {
    writeFileSync(handle, String(process.pid));
    return performProfileMigration(home, explicit, beforePublish);
  } finally {
    closeSync(handle);
    unlinkSync(lock);
  }
}
