#!/usr/bin/env node
import { buildPlugin } from "./build.mjs";
import { execFileSync } from "node:child_process";
// Build inert binary-capable packages. Run build:plugins first; no package scripts are embedded/executed.
import {
  readFile,
  writeFile,
  mkdir,
  readdir,
  lstat,
  access,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  createHash,
  sign,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import { fileURLToPath } from "node:url";

const [command = "help", target, ...args] = process.argv.slice(2);
if (
  !["pack", "release"].includes(command) ||
  !target ||
  target.startsWith("-")
) {
  console.log(
    "modera-plugin pack <directory> [--out release]\nmodera-plugin release <directory> --repo OWNER/REPO --tag vX --key /path/private.pem [--publish]",
  );
  process.exit(command === "help" || command === "--help" ? 0 : 1);
}
const pluginDirectory = resolve(target);

const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const output = resolve(option("--out", "release/plugin-market"));
const repo = option("--repo", ""),
  tag = option("--tag", "");
if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo))
  throw new Error("--repo must be OWNER/REPOSITORY");
if (tag && !/^[\w.-]+$/.test(tag)) throw new Error("Invalid release tag");
const base = option(
  "--base-url",
  repo && tag ? `https://github.com/${repo}/releases/download/${tag}/` : "",
);
if (base && new URL(base).protocol !== "https:")
  throw new Error("Public downloads require HTTPS");
const keyPath = option("--key", "");
const key = keyPath
  ? createPrivateKey(await readFile(resolve(keyPath)))
  : undefined;
if (key && key.asymmetricKeyType !== "ed25519")
  throw new Error("Use an Ed25519 signing key");
if (key && !base)
  throw new Error("Signing requires --repo and --tag, or --base-url");
if (command === "release" && !key)
  throw new Error("Release needs --key and --repo/--tag (or --base-url).");
if (
  args.includes("--publish") &&
  (command !== "release" || !key || !repo || !tag)
)
  throw new Error("Publishing requires release, --repo, --tag and --key");
if (
  await access(join(pluginDirectory, "src/index.ts")).then(
    () => true,
    () => false,
  )
)
  await buildPlugin(pluginDirectory);
const compatibility = {
  minHostVersion: option("--min-host", "0.1.0"),
  maxHostVersion: option("--max-host", "0.2.0"),
  platforms: ["any"],
};
await mkdir(output, { recursive: true });
const entries = [];
const producedAssets = [];
for (const plugin of [pluginDirectory]) {
  const manifest = JSON.parse(
    await readFile(join(plugin, "plugin.json"), "utf8"),
  );
  const files = Object.create(null);
  async function collect(path) {
    const stat = await lstat(join(plugin, path));
    if (stat.isSymbolicLink()) throw new Error("Package links are forbidden");
    if (stat.isDirectory())
      for (const file of (await readdir(join(plugin, path))).sort())
        await collect(`${path}/${file}`);
    else if (stat.isFile())
      files[path] = (await readFile(join(plugin, path))).toString("base64");
    else throw new Error("Invalid package file");
  }
  const roots = new Set([
    "plugin.json",
    "dist",

    ...Object.values(manifest.frontends ?? {}).map((frontend) => frontend.root),
  ]);
  for (const name of ["README.md", "LICENSE", "NOTICE"]) {
    try {
      await lstat(join(plugin, name));
      roots.add(name);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  for (const path of roots)
    if (path !== "dist" && path.startsWith("dist/")) continue;
    else await collect(path);
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }), {
    level: 9,
  });
  if (bytes.length > 64 * 1024 * 1024)
    throw new Error("Package exceeds 64 MiB");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const name = `${manifest.id}-${manifest.version}-${sha256.slice(0, 12)}.moderax`;
  await writeFile(join(output, name), bytes);
  producedAssets.push(name);
  entries.push({
    manifest,
    url: base
      ? new URL(name, base.endsWith("/") ? base : base + "/").href
      : name,
    sha256,
    bytes: bytes.length,
    ...compatibility,
    notes: `独立插件版本 ${manifest.version}`,
  });
}
const catalog = { format: 1, entries };
if (key) {
  const payload = Buffer.from(JSON.stringify(catalog));
  await writeFile(
    join(output, "catalog.json"),
    JSON.stringify({
      payload: payload.toString("base64"),
      signature: sign(null, payload, key).toString("base64"),
    }),
  );
  const publicKey = createPublicKey(key)
    .export({ type: "spki", format: "pem" })
    .toString();
  const url = repo
    ? `https://github.com/${repo}/releases/latest/download/catalog.json`
    : new URL("catalog.json", base).href;
  await writeFile(
    join(output, "market-source.json"),
    JSON.stringify({ url, publicKey }, null, 2),
  );
  console.log(
    `Signed catalog and ${entries.length} packages ready in ${output}`,
  );
} else {
  await writeFile(
    join(output, "catalog.preview.json"),
    JSON.stringify(catalog, null, 2),
  );
  console.log(
    `${entries.length} local packages ready in ${output}. Public catalog requires --key and a download URL.`,
  );
}

if (command === "release" && !key)
  throw new Error("Release needs --key and --repo/--tag (or --base-url).");
if (args.includes("--publish")) {
  if (command !== "release" || !key || !repo || !tag)
    throw new Error("Publishing requires release, --repo, --tag and --key");
  const assets = [...producedAssets, "catalog.json", "market-source.json"];
  execFileSync(
    "gh",
    [
      "release",
      "create",
      tag,
      "--repo",
      repo,
      "--title",
      tag,
      "--notes",
      `Modera plugin release ${tag}`,
      ...assets.map((name) => join(output, name)),
    ],
    { stdio: "inherit", shell: false },
  );
}
