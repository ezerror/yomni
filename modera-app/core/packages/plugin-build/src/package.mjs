#!/usr/bin/env node
import { buildPlugin } from "./build.mjs";
import { minimumHostVersion } from "@modera/contracts";
import { inferHostRequirements } from "./requirements.mjs";
import { execFileSync } from "node:child_process";
// Build inert binary-capable packages. Run build:plugins first; no package scripts are embedded/executed.
import { readFile, writeFile, mkdir, readdir, lstat } from "node:fs/promises";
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
    "modera-plugin pack <directory> [--out release]\nmodera-plugin release <directory> [--repo OWNER/REPO] [--tag vX] [--publish] [--key /path/private.pem]",
  );
  process.exit(command === "help" || command === "--help" ? 0 : 1);
}
const pluginDirectory = resolve(target);

const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const output = resolve(option("--out", "release/plugin-market"));
const releaseManifest = JSON.parse(
  await readFile(join(pluginDirectory, "plugin.json"), "utf8"),
);
function repositoryFromGit() {
  const remote = execFileSync("git", ["remote", "get-url", "origin"], {
    cwd: pluginDirectory,
    encoding: "utf8",
    shell: false,
  }).trim();
  const match =
    /^(?:git@github\.com:|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
      remote,
    );
  if (!match)
    throw new Error(
      "Origin must be a GitHub repository, or provide --repo OWNER/REPO",
    );
  return match[1];
}
const repo = option(
    "--repo",
    command === "release" &&
      !args.includes("--repo") &&
      !args.includes("--base-url")
      ? repositoryFromGit()
      : "",
  ),
  tag = option(
    "--tag",
    command === "release" ? `v${releaseManifest.version}` : "",
  );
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
if (command === "release" && !base)
  throw new Error("Release needs a GitHub origin, --repo, or --base-url.");
if (args.includes("--publish") && (command !== "release" || !repo || !tag))
  throw new Error("Publishing requires release and a GitHub repository");
const gh = process.env.MODERA_GH_COMMAND || "gh";
if (args.includes("--publish")) {
  execFileSync(gh, ["auth", "status"], { stdio: "inherit", shell: false });
  const dirty = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=normal"],
    {
      cwd: pluginDirectory,
      encoding: "utf8",
      shell: false,
    },
  );
  if (dirty.trim()) throw new Error("Commit plugin changes before publishing");
  const helper = `!"${gh.replaceAll("\\", "/")}" auth git-credential`;
  execFileSync(
    "git",
    [
      "-c",
      "credential.helper=",
      "-c",
      `credential.helper=${helper}`,
      "push",
      "origin",
      "HEAD",
    ],
    { cwd: pluginDirectory, stdio: "inherit", shell: false },
  );
}
await buildPlugin(pluginDirectory);
const compatibility = {
  minHostVersion: option("--min-host", "0.1.0"),
  maxHostVersion: option("--max-host", "999999.0.0"),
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
  manifest.requiresHost = inferHostRequirements(plugin, manifest);
  const floor = minimumHostVersion(manifest.requiresHost);
  const compare = (a, b) => {
    const aa = a.split(".").map(Number),
      bb = b.split(".").map(Number);
    return (
      aa.map((value, i) => value - bb[i]).find((value) => value !== 0) || 0
    );
  };
  if (compare(floor, compatibility.minHostVersion) > 0)
    compatibility.minHostVersion = floor;
  files["plugin.json"] = Buffer.from(JSON.stringify(manifest)).toString(
    "base64",
  );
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
await writeFile(
  join(output, "plugin-release.json"),
  JSON.stringify(
    {
      format: 1,
      repository: repo || undefined,
      tag,
      entries,
    },
    null,
    2,
  ),
);
producedAssets.push("plugin-release.json");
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
    `${entries.length} packages and release metadata ready in ${output}. No signing key required for repository releases.`,
  );
}

if (args.includes("--publish")) {
  const assets = key
    ? [...producedAssets, "catalog.json", "market-source.json"]
    : producedAssets;
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: pluginDirectory,
    encoding: "utf8",
    shell: false,
  }).trim();
  execFileSync(
    gh,
    [
      "release",
      "create",
      tag,
      "--repo",
      repo,
      "--target",
      commit,
      "--title",
      `${releaseManifest.name} ${releaseManifest.version}`,
      "--notes",
      `Modera plugin release ${releaseManifest.version}`,
      ...assets.map((name) => join(output, name)),
    ],
    { stdio: "inherit", shell: false },
  );
  execFileSync(gh, ["repo", "edit", repo, "--add-topic", "modera-plugin"], {
    stdio: "inherit",
    shell: false,
  });
}
